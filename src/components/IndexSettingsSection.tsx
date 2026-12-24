import type { SettingsService, SimilarNotesSettings } from "@/application/SettingsService";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { computeIndexStatus, visibleErroredEntries } from "@/application/indexStatus";
import {
    isNoteExcluded,
    noteExclusionSource,
    type NoteExclusionSettings,
} from "@/utils/noteExclusion";
import {
    buildExcludeFrontmatterSetting,
    buildExcludePathsSetting,
    onFieldLeft,
    renderExcludedFilesList,
    type ExcludedFileEntry,
} from "./fileExclusionSettings";
import log from "loglevel";
import type { App, Setting } from "obsidian";
import { Notice } from "obsidian";
import type MainPlugin from "../main";
import { renderErroredFilesList } from "./erroredFilesList";
import { RegexpExclusionTester } from "./regexpExclusionTester";
import { LoadModelModal } from "./LoadModelModal";
import { unnamedRow, type SettingRow, type SettingRowGroup } from "./settingDefinitions";

interface IndexSettingsSectionProps {
    plugin: MainPlugin;
    settingsService: SettingsService;
    app: App;
    // Read on each use: the stores can be set after the tab is created.
    readonly mTimeStore?: IndexedNoteMTimeStore;
    readonly erroredStore?: ErroredNoteStore;
    readonly noteChunkRepository?: NoteChunkRepository;
}

export class IndexSettingsSection {
    private statsContainer?: HTMLElement;
    private indexedStat?: HTMLElement;
    private erroredStat?: HTMLElement;
    private excludedStat?: HTMLElement;

    // State for dynamic updates
    private excludedFilesDescription?: HTMLElement;
    private excludedFilesList?: HTMLElement;
    private erroredFilesDescription?: HTMLElement;
    private erroredFilesList?: HTMLElement;
    private retryErroredButton?: HTMLButtonElement;
    private regexpTester: RegexpExclusionTester;

    constructor(private props: IndexSettingsSectionProps) {
        this.regexpTester = new RegexpExclusionTester(props.settingsService);
    }

    /** Current path-pattern + frontmatter-rule exclusion settings. */
    private exclusionSettings(): NoteExclusionSettings {
        const settings = this.props.settingsService.get();
        return {
            excludeFolderPatterns: settings.excludeFolderPatterns || [],
            excludeFrontmatterRules: settings.excludeFrontmatterRules || [],
        };
    }

    /** metadataCache-backed frontmatter lookup for the exclusion predicate. */
    private getFrontmatter = (
        path: string
    ): Record<string, unknown> | undefined => {
        const { app } = this.props;
        const file = app.vault.getFileByPath(path);
        if (!file) return undefined;
        return app.metadataCache.getFileCache(file)?.frontmatter;
    };

    private isExcluded = (path: string): boolean =>
        isNoteExcluded(path, this.exclusionSettings(), this.getFrontmatter);

    /**
     * Update just the statistics without rebuilding the entire section
     */
    updateStats(stats: {
        indexedNoteCount: number;
        indexedChunkCount: number;
    }): void {
        this.renderStats(stats.indexedChunkCount);
        this.updateErroredFilesList();
    }

    /**
     * Render the honest, mutually-exclusive Indexed / Errored / Excluded counts
     * (indexing-status spec §3) — replaces the old `total - indexed` guess that
     * lumped errored/pending files into "Excluded".
     */
    private renderStats(indexedChunkCount: number): void {
        if (!this.indexedStat || !this.excludedStat) return;
        const { app } = this.props;
        const allPaths = app.vault.getMarkdownFiles().map((f) => f.path);
        const indexedPaths = this.props.mTimeStore?.getAllPaths() ?? [];
        const erroredPaths = this.props.erroredStore?.getAllPaths() ?? [];

        const status = computeIndexStatus(
            allPaths,
            this.isExcluded,
            indexedPaths,
            erroredPaths
        );

        this.indexedStat.setText(
            `• Indexed: ${status.indexed} notes (${indexedChunkCount} chunks)`
        );
        if (this.erroredStat) {
            this.erroredStat.setText(`• Errored: ${status.errored} files`);
        }
        this.excludedStat.setText(`• Excluded: ${status.excluded} files`);
    }

    /**
     * The "Index", "Exclude files from index" and "Exclude content from index"
     * groups as setting definitions (settings-search spec).
     *
     * File exclusion (which files are indexed — path patterns and frontmatter
     * rules) and content exclusion (what text within a file is indexed) are
     * distinct concerns, so each gets its own group. SettingGroup can't nest
     * and Setting-level sub-headings render poorly, so sibling groups are the
     * clean way to separate them.
     */
    getDefinitionGroups(getStats: () => {
        indexedNoteCount: number;
        indexedChunkCount: number;
    }, onStatsRendered?: () => void): SettingRowGroup[] {
        const indexRows = this.getIndexSettingBuilders();
        // The first row starts a render cycle of this section: drop the
        // element refs of the previous render, and once every row is in the
        // DOM fill the stats and the errored/excluded lists.
        const [statsRow, ...restIndexRows] = indexRows;
        const firstRow: SettingRow = {
            ...statsRow,
            render: (setting, group) => {
                this.resetRenderState();
                statsRow.render(setting, group);
                window.setTimeout(() => {
                    this.renderStats(getStats().indexedChunkCount);
                    this.updateErroredFilesList();
                    this.updateExcludedFilesList();
                    this.regexpTester.run();
                    onStatsRendered?.();
                }, 0);
            },
        };

        return [
            { type: "group", heading: "Index", items: [firstRow, ...restIndexRows] },
            {
                type: "group",
                heading: "Exclude files from index",
                items: this.getFileExclusionSettingBuilders(),
            },
            {
                type: "group",
                heading: "Exclude content from index",
                items: this.getContentExclusionSettingBuilders(),
            },
        ];
    }

    /**
     * Builders for the "Index" group: general indexing config, statistics, and
     * error recovery. Exclusion settings live in their own groups
     * ({@link getFolderExclusionSettingBuilders},
     * {@link getContentExclusionSettingBuilders}).
     */
    private getIndexSettingBuilders(): SettingRow[] {
        const { plugin, settingsService } = this.props;
        const settings = settingsService.get();

        return [
            // Index statistics
            { name: "Index statistics", render: (setting) => {
                setting.setName("Index statistics");
                if (!this.statsContainer) {
                    this.statsContainer = setting.descEl.createDiv("similar-notes-stats-container");
                    this.indexedStat = this.statsContainer.createDiv("similar-notes-stat-item");
                    this.erroredStat = this.statsContainer.createDiv("similar-notes-stat-item");
                    this.excludedStat = this.statsContainer.createDiv("similar-notes-stat-item");
                }
            } },
            // Indexing delay
            { name: "Indexing delay", render: (setting) => {
                setting
                    .setName("Indexing delay")
                    .setDesc("Wait time (seconds) after file changes before indexing. Higher values reduce API costs for paid providers.")
                    .addText((text) => {
                        text.inputEl.type = "number";
                        text.inputEl.min = "0";
                        text.inputEl.max = "60";
                        text.inputEl.step = "1";
                        text.setValue(String(settings.indexingDelaySeconds ?? 1));
                        text.setPlaceholder("1");
                        text.onChange(async (value) => {
                            const numValue = parseInt(value, 10);
                            if (!isNaN(numValue) && numValue >= 0 && numValue <= 60) {
                                await settingsService.update({ indexingDelaySeconds: numValue });
                            }
                        });
                    });
            } },
            // Include frontmatter
            { name: "Include frontmatter in indexing and search", render: (setting) => {
                setting
                    .setName("Include frontmatter in indexing and search")
                    .setDesc("If enabled, the frontmatter of each note will be included in the similarity index and search. Note: Only applies to newly modified notes. Use Reindex to apply to all notes.")
                    .addToggle((toggle) => {
                        toggle.setValue(settings.includeFrontmatter).onChange(async (value) => {
                            await settingsService.update({ includeFrontmatter: value });
                            // The tester's preview drops or keeps the frontmatter with it.
                            this.regexpTester.run();
                        });
                    });
            } },
            // Reindex notes — the action that rebuilds the index from the config above
            { name: "Reindex notes", render: (setting) => {
                setting
                    .setName("Reindex notes")
                    .setDesc("Rebuild the similarity index for all notes")
                    .addButton((button) => {
                        button.setButtonText("Reindex").onClick(async () => {
                            await plugin.reindexNotes();
                        });
                    });
            } },
            // Errored files preview — mirrors the Excluded files preview exactly:
            // empty name/desc so the info column stays minimal and the box claims
            // the full control width (renders wide). The count label goes in
            // descEl; the explanation + Retry action live in the row below.
            unnamedRow((setting) => {
                setting.setDesc("");
                this.erroredFilesDescription = setting.descEl;
                this.erroredFilesList = setting.controlEl.createDiv("similar-notes-errored-files-list");
            }),
            // Retry errored notes
            { name: "Retry errored notes", render: (setting) => {
                setting
                    .setName("Retry errored notes")
                    .setDesc(
                        "Re-attempt all errored notes after fixing the cause (e.g. wrong model, Ollama down). Editing a note retries it automatically."
                    )
                    .addButton((button) => {
                        this.retryErroredButton = button.buttonEl;
                        button
                            .setButtonText("Retry errored")
                            .setTooltip("Re-queue all errored notes for another attempt")
                            .onClick(async () => {
                                await this.props.plugin.retryErroredNotes();
                                this.updateErroredFilesList();
                            });
                    });
            } },
        ];
    }

    /**
     * Builders for the "Exclude files from index" group — which files are
     * indexed: the path-glob input, the frontmatter-rule input, the preview of
     * excluded files, and the Apply action that syncs the index against both.
     */
    private getFileExclusionSettingBuilders(): SettingRow[] {
        const { settingsService } = this.props;
        const settings = settingsService.get();

        const onExclusionChanged = () => this.updateExcludedFilesList();
        const onLeft = () => this.props.plugin.settleTypedRules();

        return [
            // Exclude by path pattern
            {
                name: "Path patterns",
                // Users' words for this (issue #14 "Folder exclusion setting"):
                // Obsidian's search does not index the group heading.
                aliases: ["Exclude folders", "Exclude files"],
                render: (setting) => buildExcludePathsSetting(setting, settings, settingsService, onExclusionChanged, onLeft),
            },
            // Exclude by frontmatter rule
            {
                name: "Frontmatter properties",
                // Issue #42 "yaml metadata based exclusions".
                aliases: ["Exclude by property", "YAML"],
                render: (setting) => buildExcludeFrontmatterSetting(setting, settings, settingsService, onExclusionChanged, onLeft),
            },
            // Excluded files preview
            unnamedRow((setting) => {
                setting.setDesc("");
                this.excludedFilesDescription = setting.descEl;
                this.excludedFilesList = setting.controlEl.createDiv("similar-notes-excluded-files-list");
            }),
            // Apply exclusion rules (path patterns + frontmatter rules)
            { name: "Apply exclusion rules", render: (setting) => {
                setting
                    .setName("Apply exclusion rules")
                    .setDesc("Add or remove files to match the current path patterns and frontmatter rules, without a full reindex. Content patterns apply only on reindex or when a note is edited.")
                    .addButton((button) => {
                        button
                            .setButtonText("Apply rules")
                            .setTooltip("Sync indexed files with the current exclusion rules")
                            .onClick(async () => this.handleApplyExclusionPatterns());
                    });
            } },
        ];
    }

    /**
     * Builders for the "Exclude content from index" group — what text within a
     * file is indexed: the regex input followed by its tester.
     */
    private getContentExclusionSettingBuilders(): SettingRow[] {
        const { settingsService } = this.props;
        const settings = settingsService.get();

        return [
            // Exclude content
            {
                name: "Content patterns",
                aliases: ["Exclude content"],
                render: (setting) => this.buildExcludeContentSetting(setting, settings, settingsService),
            },
            // RegExp tester (tests the content-exclusion patterns above)
            unnamedRow((setting) => this.regexpTester.render(setting)),
        ];
    }

    private buildExcludeContentSetting(
        setting: Setting,
        settings: SimilarNotesSettings,
        settingsService: SettingsService
    ): void {
        setting
            .setName("Content patterns")
            .setDesc("Enter regular expressions to exclude content from indexing (one per line). Note: Only applies to newly modified notes. Use Reindex to apply to all notes.")
            .addTextArea((text) => {
                text.inputEl.rows = 5;
                text.inputEl.cols = 40;
                text.setValue(settings.excludeRegexPatterns.join("\n"));
                onFieldLeft(text.inputEl, () => this.props.plugin.settleTypedRules());
                const errorMessages: Map<number, string> = new Map();
                const errorLineClass = "similar-notes-regexp-error";

                const applyErrorStyles = () => {
                    const textArea = text.inputEl;
                    textArea.removeClass(errorLineClass);
                    textArea.title = "";

                    if (errorMessages.size > 0) {
                        textArea.addClass(errorLineClass);
                        const tooltipMessages = Array.from(errorMessages.entries())
                            .map(([line, message]) => `Line ${line + 1}: ${message}`)
                            .join("\n");
                        textArea.title = tooltipMessages;
                    }
                };

                text.onChange(async (value) => {
                    errorMessages.clear();
                    const lines = value.split("\n");
                    const validPatterns: string[] = [];

                    lines.forEach((pattern, index) => {
                        if (pattern.trim().length === 0) return;
                        try {
                            new RegExp(pattern);
                            validPatterns.push(pattern);
                        } catch (e) {
                            errorMessages.set(index, e instanceof Error ? e.message : String(e));
                        }
                    });

                    applyErrorStyles();
                    await settingsService.update({ excludeRegexPatterns: validPatterns });
                    this.regexpTester.run();
                });
            });
    }

    private resetRenderState(): void {
        // Reset state
        this.statsContainer = undefined;
        this.indexedStat = undefined;
        this.erroredStat = undefined;
        this.excludedStat = undefined;
        this.excludedFilesDescription = undefined;
        this.excludedFilesList = undefined;
        this.erroredFilesDescription = undefined;
        this.erroredFilesList = undefined;
        this.retryErroredButton = undefined;
        this.regexpTester.reset();
    }

    private updateErroredFilesList(): void {
        const allEntries = this.props.erroredStore?.getAll() ?? {};
        // Mirror the "Errored: N" stat's precedence: hide entries for files that
        // are now excluded (path pattern or frontmatter rule), or no longer
        // present in the vault — so the list and its count never disagree with
        // the stat.
        const vaultPaths = this.props.app.vault
            .getMarkdownFiles()
            .map((f) => f.path);
        const entries = visibleErroredEntries(
            allEntries,
            vaultPaths,
            this.isExcluded
        );

        if (this.erroredFilesDescription) {
            this.erroredFilesDescription.empty();
            this.erroredFilesDescription.createDiv().setText("Errored files:");
            this.erroredFilesDescription
                .createDiv("similar-notes-errored-count")
                .setText(`${Object.keys(entries).length} errored`);
        }

        if (this.erroredFilesList) {
            renderErroredFilesList(
                this.erroredFilesList,
                this.retryErroredButton,
                entries
            );
        }
    }

    private updateExcludedFilesList(): void {
        if (!this.excludedFilesDescription || !this.excludedFilesList) return;

        const { app } = this.props;
        const allFiles = app.vault.getMarkdownFiles();
        const exclusionSettings = this.exclusionSettings();

        // Each excluded file is badged with the mechanism that excluded it
        // (frontmatter-exclusion spec §3).
        const excludedFiles: ExcludedFileEntry[] = [];
        for (const file of allFiles) {
            const source = noteExclusionSource(
                file.path,
                exclusionSettings,
                this.getFrontmatter
            );
            if (source !== null) {
                excludedFiles.push({ path: file.path, source });
            }
        }

        renderExcludedFilesList(
            this.excludedFilesDescription,
            this.excludedFilesList,
            excludedFiles
        );
    }

    private handleApplyExclusionPatterns(): void {
        const { app, plugin } = this.props;

        const preview = plugin.previewExclusionApplication();

        if (preview.removed === 0 && preview.added === 0) {
            new Notice("No changes needed - index is already synchronized with current patterns");
            return;
        }

        let message = "Apply exclusion patterns?\n\n";
        if (preview.removed > 0 && preview.added > 0) {
            message += `This will remove ${preview.removed} files and add ${preview.added} files to the similarity index.`;
        } else if (preview.removed > 0) {
            message += `This will remove ${preview.removed} files from the similarity index.`;
        } else {
            message += `This will add ${preview.added} files to the similarity index.`;
        }
        message += "\n\nDo you want to continue?";

        new LoadModelModal(
            app,
            message,
            async () => {
                try {
                    new Notice("Applying exclusion patterns...");
                    const result = await plugin.applyExclusionPatterns();

                    let successMessage = "Exclusion patterns applied";
                    if (result.removed > 0 && result.added > 0) {
                        successMessage += ` - ${result.removed} files queued for removal, ${result.added} files queued for indexing`;
                    } else if (result.removed > 0) {
                        successMessage += ` - ${result.removed} files queued for removal`;
                    } else if (result.added > 0) {
                        successMessage += ` - ${result.added} files queued for indexing`;
                    }

                    new Notice(successMessage);
                    this.updateExcludedFilesList();
                } catch (error) {
                    log.error("Failed to apply exclusion patterns:", error);
                    new Notice(
                        `Failed to apply exclusion patterns: ${error instanceof Error ? error.message : String(error)}`
                    );
                }
            },
            () => {
                // User cancelled
            }
        ).open();
    }

}
