import type { App, Plugin } from "obsidian";
import { Menu, Notice, setIcon, setTooltip } from "obsidian";
import { Subscription, type Observable } from "rxjs";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import { computeIndexStatus } from "@/application/indexStatus";
import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { logRejection } from "@/utils/logRejection";

export interface StatusBarViewConfig {
    plugin: Plugin;
    app: App;
    noteChangeCount$: Observable<number>;
    getNotifiableChangeCount: () => number;
    downloadProgress$: Observable<number>;
    modelError$: Observable<string | null>;
    indexedNotesMTimeStore: IndexedNoteMTimeStore;
    erroredNoteStore?: ErroredNoteStore;
    noteChunkRepository: NoteChunkRepository;
    modelService: EmbeddingService;
    onRetry: () => void;
    // Whether the failed model load is one that trying again can fix (the
    // gate holds it: ModelLoadGate.offersRetry).
    canRetryLoad?: () => boolean;
    onOpenSettings: () => void;
    // Current exclusion rules; excluded notes are left out of the total so
    // the count matches the Indexed line in settings.
    isExcluded?: (path: string) => boolean;
}

type StatusBarState = "idle" | "downloading" | "indexing" | "error";

// Same names as the Model provider dropdown in settings.
const PROVIDER_LABELS: Record<
    "builtin" | "ollama" | "openai" | "gemini",
    string
> = {
    builtin: "Built-in Models",
    ollama: "Ollama",
    openai: "OpenAI / Compatible",
    gemini: "Google Gemini",
};

export class StatusBarView {
    private statusBarItem: HTMLElement;
    private lastNotifiedThreshold: number | null = null;
    private lastError: string | null = null;

    private currentState: StatusBarState = "idle";
    private downloadProgress = 100;
    private noteChangeCount = 0;

    private readonly subscriptions = new Subscription();
    private clickHandler?: (evt: MouseEvent) => void;

    constructor(private config: StatusBarViewConfig) {
        this.statusBarItem = this.config.plugin.addStatusBarItem();
        this.statusBarItem.addClass("similar-notes-status-bar");
        setTooltip(this.statusBarItem, "Similar Notes", { placement: "top" });

        this.setupClickHandler();
        this.subscribeToObservables();
        this.updateDisplay();
    }

    private setupClickHandler(): void {
        this.clickHandler = (evt) => {
            logRejection(this.showMenu(evt), "show status bar menu");
        };
        this.statusBarItem.addEventListener("click", this.clickHandler);
    }

    private subscribeToObservables(): void {
        this.subscriptions.add(
            this.config.downloadProgress$.subscribe((progress) => {
                this.downloadProgress = progress;
                this.updateState();
            })
        );

        this.subscriptions.add(
            this.config.noteChangeCount$.subscribe((count) => {
                this.noteChangeCount = count;

                const noticeCount = this.config.getNotifiableChangeCount();
                // Show notice when crossing 100-note thresholds
                if (noticeCount > 10) {
                    const currentThreshold =
                        Math.floor((noticeCount - 1) / 100) * 100 + 100;
                    if (
                        this.lastNotifiedThreshold !== null &&
                        currentThreshold < this.lastNotifiedThreshold
                    ) {
                        new Notice(
                            `Similar Notes: ${noticeCount} notes remaining to index`
                        );
                    }
                    this.lastNotifiedThreshold = currentThreshold;
                } else {
                    this.lastNotifiedThreshold = null;
                }

                this.updateState();
            })
        );

        this.subscriptions.add(
            this.config.modelError$.subscribe((error) => {
                this.lastError = error;
                this.updateState();
            })
        );

    }

    private updateState(): void {
        let newState: StatusBarState;

        if (this.lastError) {
            newState = "error";
        } else if (this.downloadProgress < 100) {
            newState = "downloading";
        } else if (this.noteChangeCount > 10) {
            newState = "indexing";
        } else {
            newState = "idle";
        }

        if (newState !== this.currentState) {
            this.currentState = newState;
        }
        this.updateDisplay();
    }

    private updateDisplay(): void {
        this.statusBarItem.empty();
        this.statusBarItem.removeClass("has-error");

        const iconEl = this.statusBarItem.createSpan({ cls: "status-bar-item-icon" });

        switch (this.currentState) {
            case "error":
                setIcon(iconEl, "alert-triangle");
                this.statusBarItem.addClass("has-error");
                break;
            case "downloading":
                setIcon(iconEl, "telescope");
                this.statusBarItem.createSpan({
                    text: ` ${Math.floor(this.downloadProgress)}%`,
                });
                break;
            case "indexing":
                setIcon(iconEl, "telescope");
                this.statusBarItem.createSpan({
                    text: ` ${this.noteChangeCount} to index`,
                });
                break;
            case "idle":
            default:
                setIcon(iconEl, "telescope");
                break;
        }
    }

    private async showMenu(evt: MouseEvent): Promise<void> {
        const menu = new Menu();

        // Header
        menu.addItem((item) =>
            item.setTitle("Similar Notes").setIsLabel(true)
        );

        menu.addSeparator();

        if (this.currentState === "error" && this.lastError) {
            this.addErrorItems(menu, this.lastError);
        } else {
            await this.addStatsItems(menu);
        }

        menu.addItem((item) =>
            item
                .setTitle("Settings")
                .setIcon("settings")
                .onClick(() => {
                    this.config.onOpenSettings();
                })
        );

        menu.showAtMouseEvent(evt);
    }

    private addErrorItems(menu: Menu, lastError: string): void {
        // Error state menu - keep error message and retry together
        menu.addItem((item) =>
            item.setTitle(`⚠ ${lastError}`).setIsLabel(true)
        );

        // Retry when trying again can fix it without a settings change: a
        // server that was not reached (any provider) or a failed download,
        // and the Ollama errors (start Ollama or pull the model, then retry).
        if (this.config.canRetryLoad?.() || this.isOllamaConnectionError(lastError)) {
            menu.addItem((item) =>
                item
                    .setTitle("Retry")
                    .setIcon("refresh-cw")
                    .onClick(() => {
                        this.config.onRetry();
                    })
            );
        }

        menu.addSeparator();
    }

    private async addStatsItems(menu: Menu): Promise<void> {
        // Normal state menu - show stats
        // Same count as the Indexed line in settings: a note indexed
        // before an exclusion rule matched it keeps its mtime entry until
        // the rules are applied, so the raw store size could exceed the
        // total of non-excluded notes.
        const isExcluded = this.config.isExcluded ?? (() => false);
        const status = computeIndexStatus(
            this.config.app.vault.getMarkdownFiles().map((f) => f.path),
            isExcluded,
            this.config.indexedNotesMTimeStore.getAllPaths(),
            this.config.erroredNoteStore?.getAllPaths() ?? []
        );
        const indexedNoteCount = status.indexed;
        const totalNoteCount = status.total - status.excluded;

        let chunkCount = 0;
        try {
            chunkCount = await this.config.noteChunkRepository.count();
        } catch {
            // Ignore errors when getting chunk count
        }

        const modelId = this.config.modelService.getCurrentModelId();
        const providerType = this.config.modelService.getCurrentProviderType();

        // Same precedence as the settings list (visibleErroredEntries): an
        // entry for a note deleted or excluded since it errored is not Errored.
        const erroredSuffix =
            status.errored > 0 ? ` (${status.errored} errored)` : "";
        menu.addItem((item) =>
            item
                .setTitle(
                    `Indexed: ${indexedNoteCount}/${totalNoteCount} notes (${chunkCount} chunks)${erroredSuffix}`
                )
                .setIsLabel(true)
        );

        if (modelId) {
            const providerLabel = providerType
                ? PROVIDER_LABELS[providerType]
                : PROVIDER_LABELS.builtin;
            menu.addItem((item) =>
                item.setTitle(`Model: ${modelId} (${providerLabel})`).setIsLabel(true)
            );
        }

        menu.addSeparator();

        menu.addItem((item) =>
            item
                .setTitle("Reindex all")
                .setIcon("refresh-cw")
                .onClick(() => {
                    this.config.app.commands.executeCommandById(
                        "similar-notes:reindex-all-notes"
                    );
                })
        );

        if (status.errored > 0) {
            menu.addItem((item) =>
                item
                    .setTitle("Retry errored")
                    .setIcon("refresh-cw")
                    .onClick(() => {
                        this.config.app.commands.executeCommandById(
                            "similar-notes:retry-errored-notes"
                        );
                    })
            );
        }
    }

    private isOllamaConnectionError(error: string): boolean {
        return error.includes("Ollama") || error.includes("Cannot connect");
    }

    dispose(): void {
        this.subscriptions.unsubscribe();
        if (this.clickHandler) {
            this.statusBarItem.removeEventListener("click", this.clickHandler);
            this.clickHandler = undefined;
        }
        this.statusBarItem.remove();
    }
}
