import type { SimilarNotesSettings, SettingsService } from "@/application/SettingsService";
import { ResourceReleasedError } from "@/infrastructure/IdleResource";
import log from "loglevel";
import { Subject, type Observable, type Subscription } from "rxjs";
import { type EmbeddingProvider, type ModelInfo } from "./EmbeddingProvider";
import {
    GeminiEmbeddingProvider,
    type GeminiConfig,
} from "./GeminiEmbeddingProvider";
import {
    OllamaEmbeddingProvider,
    type OllamaConfig,
} from "./OllamaEmbeddingProvider";
import {
    OpenAIEmbeddingProvider,
    type OpenAIConfig,
} from "./OpenAIEmbeddingProvider";
import { isCustomOpenAIModel } from "./openaiModels";
import {
    TransformersEmbeddingProvider,
    type TransformersConfig,
} from "./TransformersEmbeddingProvider";

export class EmbeddingService {
    private provider: EmbeddingProvider | null = null;
    private currentProviderType: "builtin" | "ollama" | "openai" | "gemini" | null = null;

    constructor(private settingsService?: SettingsService) {}

    // Proxy subjects that relay provider's observables
    private modelBusy$ = new Subject<boolean>();
    private answered$ = new Subject<void>();
    private downloadProgress$ = new Subject<number>();
    private modelError$ = new Subject<string | null>();

    // Subscriptions to provider's observables
    private modelBusySubscription?: Subscription;
    private downloadProgressSubscription?: Subscription;
    private modelErrorSubscription?: Subscription;

    /**
     * Switch to a different embedding provider based on settings
     */
    async switchProvider(settings: SimilarNotesSettings): Promise<void> {
        const newProviderType = settings.modelProvider;

        // Always rebuild the provider. switchProvider runs only on start,
        // Apply and model reload; an Apply with the same model can still
        // carry a new URL, API key, max tokens or GPU setting, and the
        // reindex that follows must use them (model-apply-confirmation-spec).

        // Dispose current provider
        if (this.provider) {
            log.info(
                "Disposing current embedding provider:",
                this.currentProviderType
            );

            // Unsubscribe from current provider's observables
            this.modelBusySubscription?.unsubscribe();
            this.downloadProgressSubscription?.unsubscribe();
            this.modelErrorSubscription?.unsubscribe();

            this.provider.dispose();
            this.provider = null;
        }

        // Name the type with the provider, before its load waits on the
        // server: a switch replaced meanwhile must not write its type back
        // over the newer one when its load ends late.
        this.currentProviderType = newProviderType;

        // Create new provider
        if (newProviderType === "builtin") {
            log.info("Switching to Transformers embedding provider");
            this.provider = new TransformersEmbeddingProvider(this.settingsService);
            this.setupProviderSubscriptions();
            await this.loadModel(settings.modelId, { useGPU: settings.useGPU });
        } else if (newProviderType === "ollama") {
            log.info("Switching to Ollama embedding provider");
            const ollamaConfig: OllamaConfig = {
                url: settings.ollamaUrl || "http://localhost:11434",
                model: settings.ollamaModel || "",
            };
            this.provider = new OllamaEmbeddingProvider(ollamaConfig);
            this.setupProviderSubscriptions();
            await this.loadModel(settings.ollamaModel || "", ollamaConfig);
        } else if (newProviderType === "openai") {
            log.info("Switching to OpenAI embedding provider");
            const openaiConfig: OpenAIConfig = {
                url: settings.openaiUrl || "https://api.openai.com/v1",
                apiKey: settings.openaiApiKey,
                model: settings.openaiModel || "text-embedding-3-small",
                // The saved limit belongs to a custom model; a listed model
                // uses the default limit and leaves the saved one alone.
                maxTokens: isCustomOpenAIModel(settings.openaiModel)
                    ? settings.openaiMaxTokens
                    : undefined,
                settingsService: this.settingsService,
            };
            this.provider = new OpenAIEmbeddingProvider(openaiConfig);
            this.setupProviderSubscriptions();
            await this.loadModel(settings.openaiModel || "text-embedding-3-small", openaiConfig);
        } else if (newProviderType === "gemini") {
            log.info("Switching to Gemini embedding provider");
            const geminiConfig: GeminiConfig = {
                apiKey: settings.geminiApiKey,
                model: settings.geminiModel || "gemini-embedding-001",
                settingsService: this.settingsService,
            };
            this.provider = new GeminiEmbeddingProvider(geminiConfig);
            this.setupProviderSubscriptions();
            await this.loadModel(settings.geminiModel || "gemini-embedding-001", geminiConfig);
        } else {
            throw new Error(`Unknown provider type: ${String(newProviderType)}`);
        }

        log.info("Successfully switched to provider:", newProviderType);
        this.answered$.next();
    }

    /**
     * Setup subscriptions to relay provider's observables
     */
    private setupProviderSubscriptions(): void {
        if (!this.provider) return;

        // Subscribe to model busy observable
        this.modelBusySubscription = this.provider
            .getModelBusy$()
            .subscribe((busy) => this.modelBusy$.next(busy));

        // Subscribe to download progress observable
        this.downloadProgressSubscription = this.provider
            .getDownloadProgress$()
            .subscribe((progress) => {
                this.downloadProgress$.next(progress);
            });

        // Subscribe to model error observable
        this.modelErrorSubscription = this.provider
            .getModelError$()
            .subscribe((error: string | null) => {
                this.modelError$.next(error);
            });
    }

    /**
     * Load model with the current provider
     */
    async loadModel(
        modelId: string,
        config?: TransformersConfig | OllamaConfig | OpenAIConfig | GeminiConfig
    ): Promise<ModelInfo> {
        if (!this.provider) {
            throw new Error("No embedding provider initialized");
        }

        return await this.provider.loadModel(modelId, config);
    }

    async unloadModel(): Promise<void> {
        if (!this.provider) {
            return;
        }
        await this.provider.unloadModel();
    }

    /** Emits each time the model answered: a load or an embedding worked. */
    getAnswered$(): Observable<void> {
        return this.answered$.asObservable();
    }

    getModelBusy$(): Observable<boolean> {
        return this.modelBusy$.asObservable();
    }

    getDownloadProgress$(): Observable<number> {
        return this.downloadProgress$.asObservable();
    }

    getModelError$(): Observable<string | null> {
        return this.modelError$.asObservable();
    }

    async embedText(text: string): Promise<number[]> {
        return this.embedWithCurrentProvider((provider) => provider.embedText(text));
    }

    async embedTexts(texts: string[]): Promise<number[][]> {
        return this.embedWithCurrentProvider((provider) => provider.embedTexts(texts));
    }

    private async embedWithCurrentProvider<T>(embed: (provider: EmbeddingProvider) => Promise<T>): Promise<T> {
        const provider = this.provider;
        if (!provider) {
            throw new Error("No embedding provider initialized");
        }
        // A remote request is not cancelled by dispose. Cancel a late result
        // or failure from a replaced model before it reaches the new index.
        const replaced = () =>
            this.provider !== provider &&
            new ResourceReleasedError("Embedding provider was replaced");
        let embeddings: T;
        try {
            embeddings = await embed(provider);
        } catch (error) {
            throw replaced() || error;
        }
        const cancelled = replaced();
        if (cancelled) throw cancelled;
        this.answered$.next();
        return embeddings;
    }

    async countTokens(text: string): Promise<number> {
        if (!this.provider) {
            throw new Error("No embedding provider initialized");
        }
        return await this.provider.countTokens(text);
    }

    public getVectorSize(): number {
        if (!this.provider) {
            throw new Error("No embedding provider initialized");
        }
        return this.provider.getVectorSize();
    }

    public getMaxTokens(): number {
        if (!this.provider) {
            throw new Error("No embedding provider initialized");
        }
        return this.provider.getMaxTokens();
    }

    /**
     * Truncate text to fit within the maximum token limit
     * Uses binary search for efficiency
     */
    async truncateToMaxTokens(text: string): Promise<string> {
        if (!this.provider) {
            throw new Error("No embedding provider initialized");
        }

        const maxTokens = this.provider.getMaxTokens();
        const tokenCount = await this.provider.countTokens(text);

        if (tokenCount <= maxTokens) {
            return text;
        }

        // Binary search to find the right truncation point
        let left = 0;
        let right = text.length;
        let result = "";

        while (left < right) {
            const mid = Math.floor((left + right + 1) / 2);
            const truncated = text.substring(0, mid);
            const count = await this.provider.countTokens(truncated);

            if (count <= maxTokens) {
                result = truncated;
                left = mid;
            } else {
                right = mid - 1;
            }
        }

        return result;
    }

    public isModelLoaded(): boolean {
        return this.provider?.isModelLoaded() ?? false;
    }

    public getCurrentModelId(): string | null {
        return this.provider?.getCurrentModelId() ?? null;
    }

    public getCurrentProviderType(): "builtin" | "ollama" | "openai" | "gemini" | null {
        return this.currentProviderType;
    }

    public dispose(): void {
        // Clean up subscriptions
        this.modelBusySubscription?.unsubscribe();
        this.downloadProgressSubscription?.unsubscribe();
        this.modelErrorSubscription?.unsubscribe();

        if (this.provider) {
            this.provider.dispose();
            this.provider = null;
        }
        this.currentProviderType = null;
    }

    public setLogLevel(level: log.LogLevelDesc): void {
        // Only TransformersEmbeddingProvider supports log level setting
        if (this.provider instanceof TransformersEmbeddingProvider) {
            this.provider.setLogLevel(level);
        }
    }

    /**
     * Check if the current provider supports parallel file processing
     * Cloud providers (OpenAI, Gemini) return true for better throughput
     * Local providers (Transformers, Ollama) return false to avoid resource contention
     */
    public supportsParallelProcessing(): boolean {
        return this.provider?.supportsParallelProcessing() ?? false;
    }

    /**
     * Check if the current provider supports usage tracking
     * Cloud providers (OpenAI, Gemini) return true for cost estimation
     * Local providers (Transformers, Ollama) return false
     */
    public supportsUsageTracking(): boolean {
        return this.provider?.supportsUsageTracking() ?? false;
    }
}
