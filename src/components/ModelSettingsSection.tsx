import type { SettingsService, SimilarNotesSettings } from "@/application/SettingsService";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import { isCustomOpenAIModel } from "@/domain/service/openaiModels";
import { Platform, type App, type ButtonComponent, type Setting } from "obsidian";
import type MainPlugin from "../main";
import {
    applyButtonDescription,
    getApplyButtonBuilder,
    getBuiltinModelSettingBuilders,
} from "./BuiltinModelSettingsSection";
import { getGeminiSettingBuilders } from "./GeminiSettingsSection";
import { applyModelChanges } from "./modelChangesApplier";
import { buildCurrentModelDescription, nameCurrentModel } from "./modelDescriptionBuilder";
import { getOllamaSettingBuilders } from "./OllamaSettingsSection";
import { isSavedKeyWithheld, withheldKeyDescription } from "./openaiKeyScope";
import { getOpenAISettingBuilders } from "./OpenAISettingsSection";
import type { SettingRow, SettingRowGroup } from "./settingDefinitions";
import { UsageStatsSection } from "./UsageStatsSection";

interface ModelSettingsSectionProps {
    plugin: MainPlugin;
    settingsService: SettingsService;
    /** Read on each render: the service can be set after the tab is created. */
    readonly modelService?: EmbeddingService;
    app: App;
    /** Re-renders the whole settings tab (update() on 1.13+, display() before). */
    rerender: () => void;
    /** Notes in the current index, read when Apply is pressed (confirm text). */
    getIndexedNoteCount?: () => number | undefined;
}

export class ModelSettingsSection {
    private downloadProgressSubscription?: { unsubscribe: () => void };
    private modelErrorSubscription?: { unsubscribe: () => void };
    private settingsSubscription?: { unsubscribe: () => void };
    private currentDownloadProgress = 100;
    private currentModelError: string | null = null;
    private currentModelDescEl?: HTMLElement;
    private usageStatsSection: UsageStatsSection;

    // Temporary state for model changes (not saved until Apply is clicked)
    private tempModelProvider?: "builtin" | "ollama" | "openai" | "gemini";
    private tempModelId?: string;
    private tempOllamaUrl?: string;
    private tempOllamaModel?: string;
    private tempUseGPU?: boolean;
    private tempOpenaiUrl?: string;
    private tempOpenaiApiKey?: string;
    private openaiKeyEdited = false;
    private tempOpenaiModel?: string;
    private tempOpenaiMaxTokens?: number | null;
    /** The saved settings the temporary state was last synced from. */
    private tempTakenFrom?: SimilarNotesSettings;
    private tempGeminiApiKey?: string;
    private tempGeminiModel?: string;

    // Apply button and its row, for direct updates as fields are typed
    private applyButton?: ButtonComponent;
    private applyButtonSetting?: Setting;

    constructor(private props: ModelSettingsSectionProps) {
        this.usageStatsSection = new UsageStatsSection({
            settingsService: props.settingsService,
            onRender: () => props.rerender(),
        });
        if (props.modelService) {
            this.setupModelService(props.modelService);
        }
        this.setupSettingsSubscription();
    }

    /**
     * Subscribe to settings changes to update usage stats in real-time
     */
    private setupSettingsSubscription(): void {
        const { settingsService } = this.props;

        this.settingsSubscription = settingsService
            .getNewSettingsObservable()
            .subscribe((changedSettings: Partial<SimilarNotesSettings>) => {
                // Only re-render usage stats section when usageStats changes
                if ("usageStats" in changedSettings) {
                    this.rerenderUsageStatsSection();
                }
            });
    }

    /**
     * Update only the usage stats without re-rendering the entire section
     */
    private rerenderUsageStatsSection(): void {
        const settings = this.props.settingsService.get();
        // Check if current provider supports usage tracking
        if (!this.props.modelService?.supportsUsageTracking()) return;

        const stats = settings.usageStats;
        if (stats) {
            this.usageStatsSection.updateStats(stats, settings.openaiPricePerMillionTokens);
        }
    }

    /**
     * Set the EmbeddingService and update subscriptions.
     */
    setupModelService(modelService: EmbeddingService): void {
        // Clean up existing subscriptions if any
        if (this.downloadProgressSubscription) {
            this.downloadProgressSubscription.unsubscribe();
        }
        if (this.modelErrorSubscription) {
            this.modelErrorSubscription.unsubscribe();
        }

        // Subscribe to download progress changes
        this.downloadProgressSubscription = modelService
            .getDownloadProgress$()
            .subscribe((progress) => {
                const previousProgress = this.currentDownloadProgress;
                this.currentDownloadProgress = progress;
                // Update the "Current model" text if progress changed
                if (previousProgress !== progress) {
                    this.refreshCurrentModel();
                }
            });

        // Subscribe to model error changes
        this.modelErrorSubscription = modelService
            .getModelError$()
            .subscribe((error) => {
                const previousError = this.currentModelError;
                this.currentModelError = error;
                // Update the "Current model" text if error changed
                if (previousError !== error) {
                    this.refreshCurrentModel();
                }
            });
    }

    /**
     * Clean up subscriptions
     */
    destroy(): void {
        if (this.downloadProgressSubscription) {
            this.downloadProgressSubscription.unsubscribe();
            this.downloadProgressSubscription = undefined;
        }
        if (this.modelErrorSubscription) {
            this.modelErrorSubscription.unsubscribe();
            this.modelErrorSubscription = undefined;
        }
        if (this.settingsSubscription) {
            this.settingsSubscription.unsubscribe();
            this.settingsSubscription = undefined;
        }
    }

    /**
     * The "Model" group (and the "API usage" group for providers that track
     * usage) as setting definitions (settings-search spec). Rebuilt on every
     * tab render; provider-specific rows stay in the list with `visible`, so
     * switching provider is a re-render, not a structure change of its own.
     */
    getDefinitionGroups(): SettingRowGroup[] {
        const { settingsService } = this.props;
        const settings = settingsService.get();

        this.syncTempState(settings);

        const modelItems: SettingRow[] = [
            {
                name: "Current model",
                render: (setting) => {
                    nameCurrentModel(setting).setDesc(this.currentModelDescription());
                    this.currentModelDescEl = setting.descEl;
                },
            },
            {
                name: "Model provider",
                // Provider rows are hidden unless their provider is selected,
                // so searching for them lands on this picker instead (spec rule 5).
                aliases: ["OpenAI", "OpenRouter", "Gemini", "Ollama", "API key", "Server URL"],
                render: (setting) => {
                    setting
                        .setName("Model provider")
                        .setDesc("Choose between built-in models, Ollama, OpenAI API, or Google Gemini")
                        .addDropdown((dropdown) => {
                            dropdown
                                .addOption("builtin", "Built-in Models")
                                .addOption("ollama", "Ollama")
                                .addOption("openai", "OpenAI / Compatible")
                                .addOption("gemini", "Google Gemini")
                                .setValue(this.tempModelProvider || "builtin")
                                .onChange((value: "builtin" | "ollama" | "openai" | "gemini") => {
                                    this.tempModelProvider = value;
                                    // Redraw settings to show/hide provider-specific options
                                    this.props.rerender();
                                });
                        });
                },
            },
            ...this.getProviderSettingRows(settings),
            this.getApplyButtonBuilder(settings),
        ];

        const groups: SettingRowGroup[] = [
            { type: "group", heading: "Model", items: modelItems },
        ];

        // Usage stats (only for providers that support usage tracking)
        if (this.props.modelService?.supportsUsageTracking()) {
            groups.push(this.usageStatsSection.getDefinitionGroup());
        }
        return groups;
    }

    /** "Current model" text: model info plus download progress or error. */
    private currentModelDescription(): string {
        const settings = this.props.settingsService.get();
        let currentModelDesc = buildCurrentModelDescription(settings, settings.cachedModelInfo);

        // Add download progress if downloading
        if (
            this.currentDownloadProgress < 100 &&
            settings.modelProvider === "builtin"
        ) {
            currentModelDesc += ` - Downloading: ${Math.floor(
                this.currentDownloadProgress
            )}%`;
        }

        // Add error status if there's an error
        if (this.currentModelError) {
            currentModelDesc += ` - Error: ${this.currentModelError}`;
        }
        return currentModelDesc;
    }

    /**
     * Download progress and model errors change only the "Current model" text:
     * update it in place, like the index statistics, instead of re-rendering.
     */
    private refreshCurrentModel(): void {
        this.currentModelDescEl?.setText(this.currentModelDescription());
    }

    private getProviderSettingRows(settings: SimilarNotesSettings): SettingRow[] {
        const onRender = () => this.props.rerender();
        const shownFor = (provider: NonNullable<typeof this.tempModelProvider>) =>
            (row: SettingRow): SettingRow => ({
                ...row,
                id: `${provider}:${row.name}`,
                visible: () => this.tempModelProvider === provider,
            });

        const builtin = getBuiltinModelSettingBuilders({
            settings,
            tempModelId: this.tempModelId,
            tempUseGPU: this.tempUseGPU,
            onModelIdChange: (value: string) => {
                this.tempModelId = value;
            },
            onUseGPUChange: (value: boolean) => {
                this.tempUseGPU = value;
            },
            onRender,
            updateApplyButtonState: () => this.updateApplyButtonState(settings),
            isMobile: Platform.isMobileApp,
        }).map(shownFor("builtin"));

        const ollama = this.getOllamaRows(settings).map(shownFor("ollama"));
        const openai = this.getOpenAIRows(settings, onRender).map(shownFor("openai"));

        const gemini = getGeminiSettingBuilders({
            settings,
            tempGeminiApiKey: this.tempGeminiApiKey,
            tempGeminiModel: this.tempGeminiModel,
            onGeminiApiKeyChange: (value: string) => {
                this.tempGeminiApiKey = value;
                this.updateApplyButtonState(settings);
            },
            onGeminiModelChange: (value: string) => {
                this.tempGeminiModel = value;
                this.updateApplyButtonState(settings);
            },
            onRender,
            getTempValues: () => ({
                apiKey: this.tempGeminiApiKey,
                model: this.tempGeminiModel,
            }),
        }).map(shownFor("gemini"));

        return [...builtin, ...ollama, ...openai, ...gemini];
    }

    /** Ollama rows; the first row fetches the model list once it renders. */
    private getOllamaRows(settings: SimilarNotesSettings): SettingRow[] {
        const ollamaResult = getOllamaSettingBuilders({
            settings,
            tempOllamaUrl: this.tempOllamaUrl,
            tempOllamaModel: this.tempOllamaModel,
            onOllamaUrlChange: (value: string) => {
                this.tempOllamaUrl = value;
            },
            onOllamaModelChange: (value: string) => {
                this.tempOllamaModel = value;
            },
            updateApplyButtonState: () => this.updateApplyButtonState(settings),
            onDropdownCreated: () => {
                // Dropdown reference handled internally
            },
        });
        const ollama = [...ollamaResult.builders];
        // Fetch models after the Ollama rows render, and only while Ollama is
        // the selected provider: Obsidian draws the hidden rows of the other
        // providers too, and the list request goes to the Ollama server.
        // Selecting Ollama re-renders the tab, which draws this row again.
        if (ollama.length > 0) {
            const first = ollama[0];
            ollama[0] = {
                ...first,
                render: (setting, group) => {
                    first.render(setting, group);
                    if (this.tempModelProvider !== "ollama") return;
                    window.setTimeout(() => void ollamaResult.fetchModels(), 0);
                },
            };
        }
        return ollama;
    }

    /** The key for the server in the URL field: "" when the saved one is another server's. */
    private openaiKeyToUse = (settings: SimilarNotesSettings) => (this.isKeyWithheld(settings) ? "" : this.tempOpenaiApiKey);
    private isKeyWithheld = (settings: SimilarNotesSettings) =>
        isSavedKeyWithheld(settings, this.tempOpenaiUrl, this.openaiKeyEdited);

    private getOpenAIRows(
        settings: SimilarNotesSettings,
        onRender: () => void
    ): SettingRow[] {
        return getOpenAISettingBuilders({
            settings,
            tempOpenaiUrl: this.tempOpenaiUrl,
            tempOpenaiApiKey: this.openaiKeyToUse(settings),
            tempOpenaiModel: this.tempOpenaiModel,
            tempOpenaiMaxTokens: this.tempOpenaiMaxTokens,
            onOpenaiUrlChange: (value: string) => {
                this.tempOpenaiUrl = value;
                this.updateApplyButtonState(settings);
            },
            onOpenaiApiKeyChange: (value: string) => {
                // Back to what the field shows untouched is not an edit: a
                // letter typed and deleted must not free the saved key for
                // another server.
                this.openaiKeyEdited = value !== (isSavedKeyWithheld(settings, this.tempOpenaiUrl, false) ? "" : settings.openaiApiKey ?? "");
                this.tempOpenaiApiKey = this.openaiKeyEdited ? value : settings.openaiApiKey;
                this.updateApplyButtonState(settings);
            },
            onOpenaiModelChange: (value: string) => {
                this.tempOpenaiModel = value;
                this.updateApplyButtonState(settings);
            },
            onOpenaiMaxTokensChange: (value) => {
                this.tempOpenaiMaxTokens = value;
                this.updateApplyButtonState(settings);
            },
            onRender,
            getTempValues: () => ({
                url: this.tempOpenaiUrl, apiKey: this.openaiKeyToUse(settings), model: this.tempOpenaiModel,
            }),
            withheldKeyDesc: () => withheldKeyDescription(settings, this.tempOpenaiUrl, this.openaiKeyEdited),
        });
    }

    private getApplyButtonBuilder(settings: SimilarNotesSettings): SettingRow {
        const hasChanges = this.hasModelChanges(settings);

        return getApplyButtonBuilder({
            hasChanges,
            tempModelProvider: this.tempModelProvider,
            onApply: async () => {
                if (!this.hasModelChanges(settings)) return;
                await applyModelChanges({
                    plugin: this.props.plugin,
                    settingsService: this.props.settingsService,
                    app: this.props.app,
                    settings,
                    tempModelProvider: this.tempModelProvider,
                    tempModelId: this.tempModelId,
                    tempOllamaUrl: this.tempOllamaUrl,
                    tempOllamaModel: this.tempOllamaModel,
                    tempUseGPU: this.tempUseGPU,
                    tempOpenaiUrl: this.tempOpenaiUrl,
                    tempOpenaiApiKey: this.openaiKeyToUse(settings),
                    tempOpenaiModel: this.tempOpenaiModel,
                    tempOpenaiMaxTokens: this.tempOpenaiMaxTokens,
                    tempGeminiApiKey: this.tempGeminiApiKey,
                    tempGeminiModel: this.tempGeminiModel,
                    indexedNoteCount: this.props.getIndexedNoteCount?.(),
                    onComplete: () => {
                        this.clearTempState();
                        this.props.rerender();
                    },
                });
            },
            onButtonCreated: (button: ButtonComponent, setting: Setting) => {
                this.applyButton = button;
                this.applyButtonSetting = setting;
            },
        });
    }


    private hasModelChanges(settings: SimilarNotesSettings): boolean {
        return (
            this.tempModelProvider !== settings.modelProvider ||
            (this.tempModelProvider === "builtin" &&
                this.tempModelId !== undefined &&
                this.tempModelId !== settings.modelId) ||
            (this.tempModelProvider === "ollama" &&
                (this.tempOllamaUrl !== settings.ollamaUrl ||
                    this.tempOllamaModel !== settings.ollamaModel)) ||
            (this.tempModelProvider === "builtin" &&
                this.tempUseGPU !== settings.useGPU) ||
            (this.tempModelProvider === "openai" &&
                (this.tempOpenaiUrl !== settings.openaiUrl ||
                    this.tempOpenaiApiKey !== settings.openaiApiKey ||
                    this.tempOpenaiModel !== settings.openaiModel ||
                    (this.tempOpenaiMaxTokens !== undefined &&
                        // Hidden for a listed model, where it has no effect
                        isCustomOpenAIModel(this.tempOpenaiModel) &&
                        (this.tempOpenaiMaxTokens ?? undefined) !== settings.openaiMaxTokens))) ||
            (this.tempModelProvider === "gemini" &&
                (this.tempGeminiApiKey !== settings.geminiApiKey ||
                    this.tempGeminiModel !== settings.geminiModel))
        );
    }


    /**
     * Temporary (unapplied) state starts from the saved settings. A field the
     * user has not edited since it was taken from the saved settings follows
     * them when another path saves a new value (the GPU failure dialog turns
     * useGPU off) instead of showing the old value as a pending change.
     */
    private syncTempState(settings: SimilarNotesSettings): void {
        const taken = this.tempTakenFrom;
        const follow = <T,>(temp: T | undefined, savedBefore: T | undefined, saved: T): T =>
            temp === undefined || (taken && temp === savedBefore) ? saved : temp;
        this.tempModelProvider = follow(this.tempModelProvider, taken?.modelProvider, settings.modelProvider);
        this.tempModelId = follow(this.tempModelId, taken?.modelId, settings.modelId);
        this.tempOllamaUrl = follow(this.tempOllamaUrl, taken?.ollamaUrl, settings.ollamaUrl);
        this.tempOllamaModel = follow(this.tempOllamaModel, taken?.ollamaModel, settings.ollamaModel);
        this.tempUseGPU = follow(this.tempUseGPU, taken?.useGPU, settings.useGPU);
        this.tempOpenaiUrl = follow(this.tempOpenaiUrl, taken?.openaiUrl, settings.openaiUrl);
        this.tempOpenaiApiKey = follow(this.tempOpenaiApiKey, taken?.openaiApiKey, settings.openaiApiKey);
        this.tempOpenaiModel = follow(this.tempOpenaiModel, taken?.openaiModel, settings.openaiModel);
        this.tempGeminiApiKey = follow(this.tempGeminiApiKey, taken?.geminiApiKey, settings.geminiApiKey);
        this.tempGeminiModel = follow(this.tempGeminiModel, taken?.geminiModel, settings.geminiModel);
        this.tempTakenFrom = { ...settings };
    }

    /**
     * Drop unapplied edits and take the saved settings again right away: on
     * Obsidian 1.13+ reopening the tab redraws the rows it already holds
     * without asking for new definitions, so undefined state would show the
     * provider picker on its "builtin" fallback.
     */
    discardUnappliedEdits(): void {
        this.clearTempState();
        this.syncTempState(this.props.settingsService.get());
    }

    private clearTempState(): void {
        this.tempModelProvider = undefined;
        this.tempModelId = undefined;
        this.tempOllamaUrl = undefined;
        this.tempOllamaModel = undefined;
        this.tempUseGPU = undefined;
        this.tempOpenaiUrl = undefined;
        this.tempOpenaiApiKey = undefined;
        this.openaiKeyEdited = false;
        this.tempOpenaiModel = undefined;
        this.tempOpenaiMaxTokens = undefined;
        this.tempGeminiApiKey = undefined;
        this.tempGeminiModel = undefined;
        this.tempTakenFrom = undefined;
    }


    private updateApplyButtonState(settings: SimilarNotesSettings): void {
        if (!this.applyButton) return;

        const hasChanges = this.hasModelChanges(settings);
        const buttonText =
            this.tempModelProvider === "builtin"
                ? "Load & Apply"
                : "Apply Changes";

        this.applyButton.setButtonText(buttonText).setDisabled(!hasChanges);
        this.applyButtonSetting?.setDesc(applyButtonDescription(hasChanges));

        // Update CTA styling
        if (hasChanges) {
            this.applyButton.setCta();
        } else {
            this.applyButton.removeCta();
        }
    }
}
