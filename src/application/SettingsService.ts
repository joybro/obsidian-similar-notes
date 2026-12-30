import { Platform, type Plugin } from "obsidian";
import { type Observable, Subject } from "rxjs";
import {
    changesModelChoice, hasIndexHere, type ModelChoice, modelChoiceOf,
    readDeviceChoice, withModelChoice, withSyncedKey, writeDeviceChoice,
} from "./deviceModel";
import { followRename } from "@/utils/folderExclusion";
import { exclusionRulesOf, type ExclusionRules } from "@/utils/noteExclusion";

export interface CachedModelInfo {
    modelId: string;              // Which model this info belongs to
    parameterCount?: number;      // Total parameter count
    parameterSize?: string;       // Human-readable size (e.g., "22.7M")
    embeddingLength?: number;     // Embedding dimensions
    quantizationLevel?: string;   // Quantization level (for Ollama)
}

export interface DailyUsage {
    tokens: number;
    requestCount: number;
}

export interface TotalUsage {
    tokens: number;
    requestCount: number;
    firstUseDate: string;
}

export interface UsageStats {
    daily: Record<string, DailyUsage>; // key: "YYYY-MM-DD"
    total: TotalUsage;
}

export interface SimilarNotesSettings {
    modelProvider: "builtin" | "ollama" | "openai" | "gemini"; // Model provider type
    modelId: string; // The model ID to use for embeddings
    ollamaUrl?: string; // Ollama server URL
    ollamaModel?: string; // Ollama model name
    openaiUrl?: string; // OpenAI-compatible server URL (default: https://api.openai.com/v1)
    openaiApiKey?: string; // OpenAI API key
    openaiModel?: string; // OpenAI model name (default: text-embedding-3-small)
    openaiMaxTokens?: number; // Max tokens for custom OpenAI-compatible models (default: 8191); not applied to a listed model
    openaiPricePerMillionTokens?: number; // Price per million tokens for cost estimation
    geminiApiKey?: string; // Google Gemini API key
    geminiModel?: string; // Gemini model name (default: text-embedding-004)
    usageStats?: UsageStats; // API usage statistics
    includeFrontmatter: boolean; // Whether to include frontmatter in indexing
    showSourceChunk: boolean; // Whether to show the original chunk in the results
    showLinkButton: boolean; // Whether to show the link button on unlinked results
    useGPU: boolean; // Whether to use GPU acceleration for model inference
    excludeFolderPatterns: string[]; // Glob patterns to exclude folders/files from indexing
    excludeRegexPatterns: string[]; // Regular expressions to exclude content from indexing
    excludeFrontmatterRules: string[]; // Frontmatter rules ("key" or "key: value") to exclude notes from indexing
    rulesBeforeTyping?: ExclusionRules; // The three lists above as they were before the user began to type in one; not saved
    regexpTestInputText: string; // Saved test input for RegExp testing
    noteDisplayMode: "title" | "path" | "smart"; // How to display note names in results
    titleProperty: string; // Frontmatter property shown instead of the file name in results. Empty = file name.
    showAtBottom: boolean; // Whether to show similar notes at the bottom of notes
    sidebarResultCount: number; // Number of similar notes to show in sidebar
    bottomResultCount: number; // Number of similar notes to show at bottom of notes
    minSimilarityThreshold: number; // Hide results below this cosine similarity (0..1, 0 = no filtering)
    lastPluginVersion?: string; // Last version of the plugin that was run
    cachedModelInfo?: CachedModelInfo; // Cached model information
    indexingDelaySeconds: number; // Wait time after file changes before indexing
    semanticLinkTrigger: string; // Editor prefix that opens semantic link suggestions ([[? alternative). Empty = disabled.
}

/** The path patterns of a new install. Most vaults have none of these folders. */
export const DEFAULT_PATH_PATTERNS = ["Templates/", "Archive/", ".trash/", "Excalidraw/"];

const DEFAULT_SETTINGS: SimilarNotesSettings = {
    modelProvider: "builtin", // Default to built-in models
    modelId: "sentence-transformers/all-MiniLM-L6-v2",
    includeFrontmatter: false,
    showSourceChunk: false,
    showLinkButton: false,
    useGPU: true, // Use GPU acceleration by default
    // Excalidraw/ holds drawings stored as base64-compressed JSON — binary data
    // that can't be embedded and isn't meaningful to index (#46). Only applies to
    // new installs; existing users' saved patterns are untouched by the merge.
    excludeFolderPatterns: DEFAULT_PATH_PATTERNS,
    excludeRegexPatterns: [], // Default to no exclusion patterns
    excludeFrontmatterRules: [], // Default to no frontmatter exclusion rules
    regexpTestInputText: "", // Default to empty test input
    noteDisplayMode: "smart", // Default to smart mode (show path when duplicates exist)
    titleProperty: "", // Show file names unless the user names a property
    showAtBottom: true, // Show similar notes at the bottom by default
    sidebarResultCount: 10, // Default to 10 results in sidebar
    bottomResultCount: 5, // Default to 5 results at bottom
    minSimilarityThreshold: 0, // No filtering by default
    indexingDelaySeconds: 1, // Default to 1 second delay
    semanticLinkTrigger: ";;", // Default standalone trigger for semantic link suggestions
};

const RULE_KEYS = ["excludeFolderPatterns", "excludeFrontmatterRules", "excludeRegexPatterns"] as const;

export class SettingsService {
    private settings: SimilarNotesSettings;
    /** The model last applied on any device: what the file holds, and what a new device starts with. */
    private sharedChoice: ModelChoice = {};
    private newSettingsObservable$ = new Subject<
        Partial<SimilarNotesSettings>
    >();

    constructor(private plugin: Plugin) {}

    async load(): Promise<void> {
        const data = (await this.plugin.loadData()) as Partial<SimilarNotesSettings> | null;
        this.settings = { ...DEFAULT_SETTINGS, ...data };

        if (data) {
            this.sharedChoice = modelChoiceOf(data);
            await this.useDeviceChoice(data);
        } else {
            // For new mobile installations, default to OpenAI provider
            // Built-in models can cause crashes on mobile devices
            if (Platform.isMobileApp) this.settings.modelProvider = "openai";
            this.sharedChoice = modelChoiceOf(this.settings);
            // The settings of another device can arrive after this start.
            writeDeviceChoice(this.plugin.app, this.sharedChoice);
        }
    }

    /** The file can come from another device: the model is this device's own (model-per-device spec). */
    private async useDeviceChoice(file: Partial<SimilarNotesSettings>): Promise<void> {
        const { app } = this.plugin;
        const device = readDeviceChoice(app);
        if (device) {
            const choice = withSyncedKey(device, file);
            // The defaults again, in case an entry is missing from the stored choice.
            this.settings = { ...DEFAULT_SETTINGS, ...withModelChoice(this.settings, choice) };
        } else if (Platform.isMobileApp && this.settings.modelProvider === "builtin" && !(await hasIndexHere(app))) {
            // A phone's first start with settings from a computer: like a new installation.
            this.settings.modelProvider = "openai";
        }
        // Later changes on other devices leave the model in use here alone.
        writeDeviceChoice(app, modelChoiceOf(this.settings));
    }

    async save(): Promise<void> {
        const saved = withModelChoice(this.settings, this.sharedChoice);
        delete saved.rulesBeforeTyping;
        await this.plugin.saveData(saved);
    }

    get(): SimilarNotesSettings {
        return this.settings;
    }

    getNewSettingsObservable(): Observable<Partial<SimilarNotesSettings>> {
        return this.newSettingsObservable$.asObservable();
    }

    async update(newSettings: Partial<SimilarNotesSettings>): Promise<void> {
        // The settings tab saves a rule at every key: keep what it was before
        // the first one until settleRules (utils/noteExclusion rulesInUse).
        const typesRule = RULE_KEYS.some((key) => newSettings[key] !== undefined);
        const rulesBeforeTyping = this.settings.rulesBeforeTyping
            ?? (typesRule ? exclusionRulesOf(this.settings) : undefined);
        this.settings = { ...this.settings, ...newSettings, rulesBeforeTyping };
        if (changesModelChoice(newSettings)) {
            writeDeviceChoice(this.plugin.app, modelChoiceOf(this.settings));
            // Apply names the provider. The rest is about this device only, such
            // as the GPU being turned off after it failed here.
            // What it does not name stays: a server address goes with its key.
            if (newSettings.modelProvider !== undefined) this.sharedChoice = modelChoiceOf({ ...this.sharedChoice, ...newSettings });
        }
        await this.save();

        this.newSettingsObservable$.next(newSettings);
    }

    /**
     * A file or folder was renamed or moved: a path pattern that names it also
     * covers its new path (followRename). Not typing, so it starts none; while a
     * rule is typed, the ones from before it follow too. The rules are changed
     * before the first await: the changes this rename queues are checked against
     * them. Returns the added patterns.
     */
    async followRename(oldPath: string, newPath: string): Promise<string[]> {
        const { excludeFolderPatterns: patterns, rulesBeforeTyping: before } = this.settings;
        const followed = followRename(patterns, oldPath, newPath);
        const followedBefore = before && followRename(before.excludeFolderPatterns, oldPath, newPath);
        if (followed === patterns && followedBefore === before?.excludeFolderPatterns) return [];
        this.settings = {
            ...this.settings,
            excludeFolderPatterns: followed,
            rulesBeforeTyping: before && followedBefore && { ...before, excludeFolderPatterns: followedBefore },
        };
        await this.save();
        this.newSettingsObservable$.next({ excludeFolderPatterns: followed });
        return followed.filter((pattern) => !patterns.includes(pattern));
    }

    /**
     * The user is done typing a rule: only the saved ones apply from here on,
     * and lists found under the earlier ones are redone. False when no rule was
     * typed.
     */
    settleRules(): boolean {
        if (!this.settings.rulesBeforeTyping) return false;
        this.settings = { ...this.settings, rulesBeforeTyping: undefined };
        const { excludeFolderPatterns, excludeFrontmatterRules } = this.settings;
        this.newSettingsObservable$.next({ excludeFolderPatterns, excludeFrontmatterRules });
        return true;
    }
}
