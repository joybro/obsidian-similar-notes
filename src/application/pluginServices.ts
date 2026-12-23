import type { App } from "obsidian";
import { logRejection } from "@/utils/logRejection";
import { isNoteExcluded } from "@/utils/noteExclusion";
import { OramaNoteChunkRepository } from "@/adapter/orama/OramaNoteChunkRepository";
import type { SimilarNotesSettingTab } from "@/components/SimilarNotesSettingTab";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import { EmbeddingService } from "@/domain/service/EmbeddingService";
import type { NoteChunkingService } from "@/domain/service/NoteChunkingService";
import { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import { TextSearchService } from "@/domain/service/TextSearchService";
import { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { MarkdownNoteChunkingService } from "@/infrastructure/MarkdownNoteChunkingService";
import { NoteChangeQueue } from "@/infrastructure/noteChangeQueue";
import { VaultNoteRepository } from "@/infrastructure/VaultNoteRepository";
import { LeafViewCoordinator } from "./LeafViewCoordinator";
import { NoteIndexingService } from "./NoteIndexingService";
import type { SettingsService } from "./SettingsService";
import { SimilarNoteCoordinator } from "./SimilarNoteCoordinator";
import { propertyTitle } from "@/utils/propertyTitle";

/** The service graph the plugin builds once the workspace layout is ready. */
export interface PluginServices {
    noteRepository: NoteRepository;
    indexedNotesMTimeStore: IndexedNoteMTimeStore;
    erroredNoteStore: ErroredNoteStore;
    modelService: EmbeddingService;
    noteChunkRepository: NoteChunkRepository;
    noteChunkingService: NoteChunkingService;
    similarNoteFinder: SimilarNoteFinder;
    isExcluded: (path: string) => boolean;
    textSearchService: TextSearchService;
    similarNoteCoordinator: SimilarNoteCoordinator;
    leafViewCoordinator: LeafViewCoordinator;
    noteChangeQueue: NoteChangeQueue;
    noteIndexingService: NoteIndexingService;
}

/**
 * Path-pattern + frontmatter-rule exclusion check against the live settings
 * and metadata cache.
 */
const noteExclusionCheck = (app: App, settingsService: SettingsService) =>
    (path: string): boolean =>
        isNoteExcluded(
            path,
            {
                excludeFolderPatterns:
                    settingsService.get().excludeFolderPatterns,
                excludeFrontmatterRules:
                    settingsService.get().excludeFrontmatterRules ?? [],
            },
            (p) => {
                const f = app.vault.getFileByPath(p);
                return f
                    ? app.metadataCache.getFileCache(f)?.frontmatter
                    : undefined;
            }
        );

/**
 * Stores, model service and chunk index. The settings tab gets each one as
 * soon as it exists, so it can open while the rest is still starting.
 */
const buildStores = async (
    app: App,
    settingsService: SettingsService,
    settingTab: SimilarNotesSettingTab
) => {
    // Create core repositories
    const noteRepository = new VaultNoteRepository(app);
    const indexedNotesMTimeStore = new IndexedNoteMTimeStore();
    const erroredNoteStore = new ErroredNoteStore();

    // Now that mTimeStore is initialized, set it in the settings tab
    settingTab.setMTimeStore(indexedNotesMTimeStore);
    settingTab.setErroredStore(erroredNoteStore);

    // Create services in proper dependency order
    const modelService = new EmbeddingService(settingsService);
    const noteChunkRepository = new OramaNoteChunkRepository(app.vault);

    // Set the model service in the settings tab
    settingTab.setModelService(modelService);

    // Initialize IndexedNoteMTimeStore with vault ID
    const vaultId = app.appId;
    await indexedNotesMTimeStore.init(vaultId);
    await erroredNoteStore.init(vaultId);

    return { noteRepository, indexedNotesMTimeStore, erroredNoteStore, modelService, noteChunkRepository };
};

/** Builds the plugin's services in dependency order. */
export const buildPluginServices = async (
    app: App,
    settingsService: SettingsService,
    settingTab: SimilarNotesSettingTab
): Promise<PluginServices> => {
    const stores = await buildStores(app, settingsService, settingTab);
    const { noteRepository, modelService, noteChunkRepository } = stores;

    // Initialize dependent services
    const noteChunkingService = new MarkdownNoteChunkingService(modelService);
    const similarNoteFinder = new SimilarNoteFinder(
        noteChunkRepository,
        noteChunkingService,
        modelService
    );
    const isExcluded = noteExclusionCheck(app, settingsService);
    const textSearchService = new TextSearchService(noteChunkRepository, modelService, isExcluded);
    const similarNoteCoordinator = new SimilarNoteCoordinator(
        app.vault,
        noteRepository,
        similarNoteFinder,
        settingsService,
        isExcluded,
        (file, fallback) =>
            propertyTitle(
                app.metadataCache.getFileCache(file)?.frontmatter,
                settingsService.get().titleProperty ?? ""
            ) ?? fallback
    );
    const leafViewCoordinator = new LeafViewCoordinator(app, similarNoteCoordinator, settingsService);

    // Initialize file change queue
    const noteChangeQueue = new NoteChangeQueue(
        app.vault,
        app.metadataCache,
        stores.indexedNotesMTimeStore,
        settingsService,
        stores.erroredNoteStore
    );
    await noteChangeQueue.initialize();
    // The model server answers: notes that failed because it was not reached
    // are queued again.
    modelService.getAnswered$().subscribe(() => {
        logRejection(noteChangeQueue.retryUnreachable(), "retry unreachable notes");
    });

    const noteIndexingService = new NoteIndexingService(
        noteRepository,
        noteChunkRepository,
        noteChangeQueue,
        noteChunkingService,
        modelService,
        similarNoteCoordinator,
        settingsService,
        app,
        stores.erroredNoteStore
    );

    return {
        ...stores,
        noteChunkingService,
        similarNoteFinder,
        isExcluded,
        textSearchService,
        similarNoteCoordinator,
        leafViewCoordinator,
        noteChangeQueue,
        noteIndexingService,
    };
};
