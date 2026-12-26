import log from "loglevel";
import { Notice, Plugin, type WorkspaceLeaf } from "obsidian";
import type { LeafViewCoordinator } from "./application/LeafViewCoordinator";
import type { NoteIndexingService } from "./application/NoteIndexingService";
import { SettingsService } from "./application/SettingsService";
import { ModelLoadGate } from "./application/ModelLoadGate";
import { buildPluginServices } from "./application/pluginServices";
import { followRenamedExclusions } from "./application/renamedExclusions";
import { migrateDataFile } from "./utils/migrateDataFile";
import type { SimilarNoteCoordinator } from "./application/SimilarNoteCoordinator";
import type { Command } from "./commands";
import {
    ExportActiveNoteSimilarNotesCommand,
    ReindexAllNotesCommand,
    RetryErroredNotesCommand,
    SemanticSearchCommand,
    ShowSimilarNotesCommand,
    ToggleInDocumentViewCommand,
} from "./commands";
import { HOVER_LINK_SOURCE_ID } from "./components/hoverLinkPreview";
import { SemanticLinkSuggest } from "./components/SemanticLinkSuggest";
import { SimilarNotesSettingTab } from "./components/SimilarNotesSettingTab";
import { SimilarNotesSidebarView } from "./components/SimilarNotesSidebarView";
import { StatusBarView } from "./components/StatusBarView";
import { openPluginSettings } from "./components/openPluginSettings";
import { VIEW_TYPE_SIMILAR_NOTES_SIDEBAR } from "./constants/viewTypes";
import { registerEditorDropHandler } from "./editor/registerEditorDropHandler";
import type { NoteChunkRepository } from "./domain/repository/NoteChunkRepository";
import type { NoteRepository } from "./domain/repository/NoteRepository";
import type { EmbeddingService } from "./domain/service/EmbeddingService";
import type { NoteChunkingService } from "./domain/service/NoteChunkingService";
import type { SimilarNoteFinder } from "./domain/service/SimilarNoteFinder";
import type { TextSearchService } from "./domain/service/TextSearchService";
import type { ErroredNoteStore } from "./infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "./infrastructure/IndexedNoteMTimeStore";
import { needsReindexForUpgrade } from "./lifecycle/versionUpgrade";
import type { NoteChangeQueue } from "./infrastructure/noteChangeQueue";
import { logRejection } from "@/utils/logRejection";
import { rememberCard } from "@/utils/viewUtils";

const dbFileName = "similar-notes.json";

export default class MainPlugin extends Plugin {
    private leafViewCoordinator: LeafViewCoordinator;
    private settingsService: SettingsService;
    private noteChunkRepository: NoteChunkRepository;
    private noteChangeQueue: NoteChangeQueue;
    private modelService: EmbeddingService;
    private noteRepository: NoteRepository;
    private noteChunkingService: NoteChunkingService;
    private similarNoteFinder: SimilarNoteFinder;
    private textSearchService: TextSearchService;
    private similarNoteCoordinator: SimilarNoteCoordinator;
    private noteIndexingService: NoteIndexingService;
    private indexedNotesMTimeStore: IndexedNoteMTimeStore;
    private erroredNoteStore: ErroredNoteStore;
    private statusBarView: StatusBarView;
    // Not "settingTab": Obsidian keeps its own field of that name on the
    // plugin and sets it to null on unload, before onunload runs.
    private ownSettingTab: SimilarNotesSettingTab;
    private commands: Command[] = [];
    // Set once the sidebar view type is registered (in initializeServices). The
    // ribbon icon is registered earlier in onload, so this guards early clicks.
    private sidebarViewRegistered = false;
    private modelLoadGate: ModelLoadGate;
    // Set by onunload; building the services may still be running then.
    private unloaded = false;

    async onload() {
        log.setDefaultLevel(log.levels.ERROR);
        log.info("Loading Similar Notes plugin");

        // Only initialize settings during onload
        this.settingsService = new SettingsService(this);
        await this.settingsService.load();

        // Check if plugin version has changed and trigger reindex if needed
        const settings = this.settingsService.get();
        const currentVersion = this.manifest.version;
        const needsReindex = needsReindexForUpgrade(settings.lastPluginVersion, currentVersion);

        if (needsReindex) {
            log.info(`Plugin upgraded from ${settings.lastPluginVersion || 'unknown'} to ${currentVersion}. Will trigger reindex.`);
            // Update version in settings
            await this.settingsService.update({ lastPluginVersion: currentVersion });
        }

        // Add settings tab (IndexedNoteMTimeStore will be set later)
        this.ownSettingTab = new SimilarNotesSettingTab(
            this,
            this.settingsService
        );
        this.addSettingTab(this.ownSettingTab);

        // Register essential events
        this.registerEvents();

        // Register the ribbon icon early (before layout restore) so Obsidian applies
        // the user's "hide from ribbon" choice; late registration misses it (#50).
        this.addRibbonIcon("telescope", "Open Similar Notes", () => {
            logRejection(this.activateSimilarNotesView(), "open Similar Notes view");
        });

        // Defer all other initialization to onLayoutReady
        this.app.workspace.onLayoutReady(() => this.initializeServices(needsReindex));
    }

    // Obsidian calls this when a sync tool changed data.json (settings-file spec)
    onExternalSettingsChange = () => this.settingsService?.readChangesFromElsewhere();

    private async getPluginDataDir(): Promise<string> {
        const pluginDataDir = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;

        // Ensure the plugin directory exists
        if (!(await this.app.vault.adapter.exists(pluginDataDir))) {
            await this.app.vault.adapter.mkdir(pluginDataDir);
        }

        return pluginDataDir;
    }

    private registerEvents() {
        // Register events that need to be available early
        followRenamedExclusions(this, this.settingsService);
        this.registerEvent(
            this.app.workspace.on("file-open", async (file) => {
                rememberCard(this.app.workspace);
                // Use optional chaining as the coordinator may not be initialized yet
                this.modelLoadGate?.noteOpened();
                await this.similarNoteCoordinator?.onFileOpen(file);
            })
        );
        // The network came back: a load that reached no server tries again,
        // and so do the notes that could not be embedded meanwhile.
        this.registerDomEvent(window, "online", () => {
            this.modelLoadGate?.noteOpened();
            logRejection(this.noteChangeQueue?.retryUnreachable(), "retry unreachable notes");
        });

        this.registerEvent(
            this.app.workspace.on("layout-change", async () => {
                logRejection(this.leafViewCoordinator?.onLayoutChange(), "handle layout change");
            })
        );

        this.registerEvent(
            this.app.workspace.on("active-leaf-change", async (leaf) => {
                logRejection(this.leafViewCoordinator?.onActiveLeafChange(leaf), "handle active leaf change");
            })
        );
    }

    private async initializeServices(needsReindex = false) {
        const services = await buildPluginServices(this.app, this.settingsService, this.ownSettingTab);
        this.noteRepository = services.noteRepository;
        this.indexedNotesMTimeStore = services.indexedNotesMTimeStore;
        this.erroredNoteStore = services.erroredNoteStore;
        this.modelService = services.modelService;
        this.noteChunkRepository = services.noteChunkRepository;
        this.noteChunkingService = services.noteChunkingService;
        this.similarNoteFinder = services.similarNoteFinder;
        this.textSearchService = services.textSearchService;
        this.similarNoteCoordinator = services.similarNoteCoordinator;
        this.leafViewCoordinator = services.leafViewCoordinator;
        this.noteChangeQueue = services.noteChangeQueue;
        this.noteIndexingService = services.noteIndexingService;
        // Unloaded while building: register nothing, release what was built.
        if (this.unloaded) return this.disposeServices();

        this.watchIndexAndModelLoad();
        this.statusBarView = this.createStatusBarView(services.isExcluded);
        this.registerSidebarAndEditorParts(services.isExcluded);

        // Complete initialization
        // If needsReindex is true, trigger a reindex to migrate from JSON to IndexedDB
        // Notes restored with the workspace fired file-open and
        // active-leaf-change before these services existed, so nothing
        // rendered for them (obsidian-host-integration-spec section 4).
        // Render them now on the waiting line; the gate searches for the
        // active note once the model and the index are usable.
        this.modelLoadGate.begin();
        logRejection(this.leafViewCoordinator.renderNotesOpenAtStartup(), "render notes at startup");

        await this.init(this.settingsService.get().modelId, true, needsReindex);
    }

    /** Pending index counts for the panel, and the model load gate. */
    private watchIndexAndModelLoad() {
        // noteIndexingService is now initialized
        const countSub = this.similarNoteCoordinator.watchPendingIndexCount(
            this.noteIndexingService.getNoteChangeCount$(),
            (path) => this.noteChangeQueue.getQueuedCountFor(path),
            () => this.noteChangeQueue.contentPatterns()
        );
        this.register(() => countSub.unsubscribe());
        this.register(this.similarNoteCoordinator.watchVault());

        this.modelLoadGate = new ModelLoadGate(this.similarNoteCoordinator).guarding(this.textSearchService);
        const progressSub = this.modelLoadGate.watch(this.modelService.getDownloadProgress$());
        this.register(() => progressSub.unsubscribe());
    }

    private createStatusBarView(isExcluded: (path: string) => boolean): StatusBarView {
        return new StatusBarView({
            plugin: this,
            app: this.app,
            noteChangeCount$: this.noteIndexingService.getNoteChangeCount$(),
            getNotifiableChangeCount: () => this.noteChangeQueue.getNotifiableChangeCount(),
            // Filtered by the gate: reading a model from disk also reports
            // progress and must not show as a download.
            downloadProgress$: this.modelLoadGate.getShownDownloadProgress$(),
            modelError$: this.modelService.getModelError$(),
            indexedNotesMTimeStore: this.indexedNotesMTimeStore,
            erroredNoteStore: this.erroredNoteStore,
            noteChunkRepository: this.noteChunkRepository,
            modelService: this.modelService,
            isExcluded,
            onRetry: () => logRejection(this.init(this.settingsService.get().modelId, true, false), "retry model load"),
            canRetryLoad: () => this.modelLoadGate.offersRetry(),
            onOpenSettings: () => openPluginSettings(this.app),
        });
    }

    /** Sidebar view, commands, Page Preview source, link suggester, drop handler. */
    private registerSidebarAndEditorParts(isExcluded: (path: string) => boolean) {
        // Register sidebar view
        this.registerView(
            VIEW_TYPE_SIMILAR_NOTES_SIDEBAR,
            (leaf) =>
                new SimilarNotesSidebarView(
                    leaf,
                    this.similarNoteCoordinator.getNoteBottomViewModelObservable(),
                    (onDismissed) => SemanticSearchCommand.openModal(this.app, this.textSearchService, this.settingsService, { onDismissed })
                )
        );
        this.sidebarViewRegistered = true;

        // Register commands
        this.registerCommands();

        // Let Page Preview show note previews for our hover-link events
        // (bottom pane, sidebar, link suggester), with a per-source Mod-key
        // toggle in Page Preview settings.
        this.registerHoverLinkSource(HOVER_LINK_SOURCE_ID, {
            display: "Similar Notes",
            defaultMod: true,
        });

        // Register the semantic link suggester (standalone trigger; default ";;")
        this.registerEditorSuggest(
            new SemanticLinkSuggest(
                this.app,
                this.textSearchService,
                this.settingsService,
                isExcluded
            )
        );

        // Register editor-drop event handler
        registerEditorDropHandler(this);
    }

    private registerCommands() {
        // Initialize commands
        this.commands = [
            new ShowSimilarNotesCommand(this),
            new ToggleInDocumentViewCommand(this.settingsService),
            new ReindexAllNotesCommand(this),
            new RetryErroredNotesCommand(this),
            new SemanticSearchCommand(
                this.app,
                this.textSearchService,
                this.settingsService
            ),
            new ExportActiveNoteSimilarNotesCommand(this.app, this.similarNoteCoordinator, this.manifest.id),
        ];

        // Register each command
        this.commands.forEach((command) => {
            command.register(this);
        });
    }

    async activateSimilarNotesView() {
        // The ribbon icon exists from onload, but the sidebar view type is only
        // registered later in initializeServices. Guard clicks during the brief
        // startup window before initialization completes.
        if (!this.sidebarViewRegistered) {
            new Notice("Similar Notes is still loading…");
            return;
        }

        const { workspace } = this.app;
        let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_SIMILAR_NOTES_SIDEBAR)[0] ?? null;
        if (!leaf) {
            leaf = workspace.getRightLeaf(false);
            await leaf?.setViewState({ type: VIEW_TYPE_SIMILAR_NOTES_SIDEBAR, active: true });
        }
        // setViewState leaves a collapsed sidebar closed, and on a phone it
        // always starts collapsed: a new view has to be revealed too.
        if (leaf) await workspace.revealLeaf(leaf);
    }

    onunload() {
        // Sidebar leaves are not detached: Obsidian restores them in place
        // when the plugin loads again (plugin guidelines).
        // Services are built in onLayoutReady, so the plugin can be unloaded
        // (disabled, updated) before they exist or after setup failed part
        // way: release whatever was created and skip the rest.
        this.unloaded = true;
        this.statusBarView?.dispose();
        this.ownSettingTab?.dispose();
        this.noteIndexingService?.stopLoop();
        this.modelLoadGate?.close();
        logRejection(this.leafViewCoordinator?.onUnload(), "unload leaf views");
        logRejection(this.disposeServices(), "dispose services");
    }

    // Obsidian does not await onunload; the steps below keep their order here.
    private async disposeServices(): Promise<void> {
        // Explicitly dispose Orama worker
        if (this.noteChunkRepository) {
            // Call our new dispose method on the repository
            log.info("Disposing note chunk repository worker");
            await this.noteChunkRepository.dispose();
        }

        this.noteChangeQueue?.cleanup();
        // An open connection would block deleting or upgrading the database
        // while this instance is still referenced (a sidebar view keeps it).
        this.indexedNotesMTimeStore?.close();
        this.erroredNoteStore?.close();

        // Dispose of model service - do this last as it's the most memory intensive
        if (this.modelService) {
            log.info("Disposing model service");
            this.modelService.dispose();
        }

        log.info("Similar Notes plugin unloaded");
    }

    public setLogLevel(level: log.LogLevelDesc): void {
        log.setLevel(level);
        log.info(`Main thread log level set to: ${log.getLevel()}`);

        if (this.modelService) {
            this.modelService.setLogLevel(level);
        }

        if (this.noteChunkRepository?.setLogLevel) {
            this.noteChunkRepository.setLogLevel(level);
        }
    }

    async init(modelId: string, firstTime: boolean, newModel: boolean): Promise<void> {
        // Notes opened from here on wait for the model instead of failing
        // against a provider that is not loaded yet.
        const load = firstTime || newModel ? this.modelLoadGate.begin() : null;
        try {
            await this.loadModelAndIndex(firstTime, newModel, load);
        } finally {
            // Search for a note opened meanwhile, so the panel never stays
            // on the waiting line (a failed load already ended the gate).
            this.modelLoadGate.finish(load);
        }
    }

    private async loadModelAndIndex(
        firstTime: boolean,
        newModel: boolean,
        load: number | null
    ): Promise<void> {
        this.noteIndexingService.stopLoop();
        const settings = this.settingsService.get();

        try {
            if (firstTime || newModel) {
                // Switch to appropriate provider based on settings
                await this.modelService.switchProvider(settings);
                const model = settings.modelProvider === "builtin" ? settings.modelId : settings.ollamaModel;
                log.info("Model service initialized with provider:", settings.modelProvider, "and model:", model);

                logRejection(this.noteChunkingService.init(), "init chunking service");
            }
        } catch (error) {
            log.error("Failed to initialize model service:", error);
            // The index is not opened, so the panel shows the failure line
            // instead of searching; init's end() below is then a no-op.
            const retry = () => this.init(settings.modelId, firstTime, newModel);
            return this.modelLoadGate.fail(error, settings.modelProvider, retry, load, settings.openaiUrl);
        }
        // The model changed meanwhile: the newer load opens the index for it.
        if (!this.modelLoadGate.isCurrent(load)) {
            return;
        }

        const vectorSize = this.modelService.getVectorSize();
        const pluginDataDir = await this.getPluginDataDir();
        const dbPath = `${pluginDataDir}/${dbFileName}`;

        // Get vault ID for IndexedDB isolation
        const vaultId = this.app.appId;

        // Migrate existing database from old location to new location
        const oldDbPath = `${this.app.vault.configDir}/${dbFileName}`;
        await migrateDataFile(this.app.vault.adapter, oldDbPath, dbPath);

        // Start keeps the stored index; a reindex starts empty. An index of
        // another vector size (a model change whose load failed) is
        // discarded on open, and then every note is indexed again.
        // With no note metadata at all, stored rows are left over from a model
        // change or reindex that stopped before its model loaded: start empty.
        // (Errored notes alone mean indexing ran, so they are not retried.)
        const indexedNotes = this.indexedNotesMTimeStore.getCurrentIndexedNoteCount();
        const keepStored = firstTime && (
            indexedNotes > 0 ||
            this.erroredNoteStore.getCurrentErroredCount() > 0
        );
        let loaded = await this.noteChunkRepository.init(vectorSize, vaultId, keepStored);
        // Notes are listed as indexed but not one row is stored: the chunk
        // database was lost on its own (the metadata lives in another one).
        // Without this, no note would be indexed again or ever be found.
        if (loaded && keepStored && indexedNotes > 0 && (await this.noteChunkRepository.count()) === 0) {
            log.warn("No stored chunks for", indexedNotes, "indexed notes; indexing every note again");
            loaded = false;
        }
        if (!loaded) {
            if (firstTime) await this.indexedNotesMTimeStore.clear();
            logRejection(this.noteChangeQueue.enqueueAllNotes(), "queue all notes for reindex");
        }

        // Pass NoteChunkRepository to the settings tab after it's initialized
        await this.ownSettingTab.setNoteChunkRepository(this.noteChunkRepository);

        if (firstTime) {
            // Notes indexed before title rows existed get them now
            // (title-vector spec "Backfill"). A reindex writes them anyway.
            await this.noteIndexingService.enqueueTitleBackfill();
        }

        // Not if the plugin unloaded while the index was opening.
        if (this.modelLoadGate.isCurrent(load)) this.noteIndexingService.startLoop();
    }

    // Re-queue all terminally-errored notes for another attempt
    async retryErroredNotes(): Promise<void> {
        await this.noteChangeQueue.retryErrored();
    }

    // Handle reindexing of notes. False when the model failed to load again
    // (provider still down): nothing was queued, so there is no reindex to report.
    async reindexNotes(): Promise<boolean> {
        // Asking for a reindex ends the typing of a rule (a tap may keep the cursor in the field).
        this.settleTypedRules();
        // It needs the loaded model; run during a load it would throw and end
        // the panel's waiting line early.
        await this.modelLoadGate.settled();
        // Clear the mTime store to ensure all notes are reindexed
        await this.indexedNotesMTimeStore.clear();
        await this.erroredNoteStore.clear();
        // After a failed load (provider down at start) the model loads again first.
        await this.init(this.settingsService.get().modelId, false, this.modelLoadGate.needsModelLoad());
        return !this.modelLoadGate.needsModelLoad();
    }

    // Apply current exclusion patterns to synchronize index with current patterns
    async applyExclusionPatterns(): Promise<{
        removed: number;
        added: number;
    }> {
        return await this.noteChangeQueue.applyExclusionPatterns();
    }

    // The exclusion fields are left: see NoteChangeQueue.settleTypedRules
    settleTypedRules(): void {
        // Settings can be used before the queue is built.
        if (this.noteChangeQueue) this.noteChangeQueue.settleTypedRules();
        else this.settingsService.settleRules();
    }

    // Preview how many files would be changed by current patterns
    previewExclusionApplication(): { removed: number; added: number } {
        return this.noteChangeQueue.previewExclusionApplication();
    }

    async changeModel(modelId: string): Promise<void> {
        // modelId parameter is kept for backward compatibility but not used
        // The actual model info is taken from settings
        // Clear the mTime store to ensure all notes are reindexed
        await this.indexedNotesMTimeStore.clear();
        await this.erroredNoteStore.clear();
        await this.init(modelId, false, true);
    }

    /**
     * Load the current model again without reindexing. Its only caller is
     * the download retry after a failed reload (ModelLoadGate.fail).
     */
    async reloadModel(): Promise<void> {
        // Stop the indexing service to prevent any operations during model reload
        this.noteIndexingService.stopLoop();

        // Get current settings
        const settings = this.settingsService.get();

        const load = this.modelLoadGate.begin();
        try {
            // Reload the model with current settings
            await this.modelService.switchProvider(settings);
        } catch (error) {
            log.error("Failed to reload model:", error);
            // Error state is handled by modelError$ observable in StatusBarView
            this.modelLoadGate.fail(error, settings.modelProvider, () => this.reloadModel(), load, settings.openaiUrl);
        } finally {
            // Restart the indexing service whether the model load succeeded or
            // failed, unless a newer load took over (it starts the loop itself)
            if (this.modelLoadGate.finish(load)) {
                this.noteIndexingService.startLoop();
            }
        }
    }
}
