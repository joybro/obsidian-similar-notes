import type { SettingsService } from "@/application/SettingsService";
import { GPUSettingModal } from "@/components/GPUSettingModal";
import { WorkerManager } from "@/infrastructure/WorkerManager";
import { IdleResource } from "@/infrastructure/IdleResource";
import {
    handleEmbeddingLoadError,
    isGPUError,
    TRANSFORMERS_ERROR_PATTERNS,
} from "@/utils/errorHandling";
import * as Comlink from "comlink";
import log from "loglevel";
import { type App, Notice } from "obsidian";
import { type Observable, Subject } from "rxjs";
import { type EmbeddingProvider, type ModelInfo } from "./EmbeddingProvider";
import type { TransformersWorker } from "./transformers.worker";
// @ts-expect-error - Worker import handled by bundler
import InlineWorkerModule from "./transformers.worker";
import { logRejection } from "@/utils/logRejection";

// The bundler's inline-worker plugin turns the import into a Worker constructor;
// TypeScript only sees the worker module, so type the constructor here once.
const InlineWorker = InlineWorkerModule as unknown as new () => Worker;

export interface TransformersConfig {
    useGPU: boolean;
}

// See docs/builtin-idle-memory-spec.md. Terminate the worker realm, not just
// the model session: the runtime may retain reusable WebGPU buffers.
const GPU_IDLE_MS = 60_000;

interface LoadedWorker {
    manager: WorkerManager<TransformersWorker>;
    worker: Comlink.Remote<TransformersWorker>;
    info: ModelInfo;
}

export class TransformersEmbeddingProvider implements EmbeddingProvider {
    private session: IdleResource<LoadedWorker> | null = null;
    private revision = 0;
    private sessionUsesGPU = false;
    // False after a worker replacement until a request succeeds again.
    private canReplaceWorker = true;
    private modelId: string | null = null;
    private vectorSize: number | null = null;
    private maxTokens: number | null = null;
    private modelBusy$ = new Subject<boolean>();
    private downloadProgress$ = new Subject<number>();
    private modelError$ = new Subject<string | null>();

    constructor(private settingsService?: SettingsService) {}

    async loadModel(
        modelId: string,
        config?: TransformersConfig
    ): Promise<ModelInfo> {
        const useGPU = config?.useGPU ?? true;
        log.info("Loading Transformers model", modelId, "with GPU:", useGPU);

        // Clear any previous error state
        this.modelError$.next(null);

        // Clean up existing worker if any
        this.dispose();
        const revision = this.revision;

        try {
            return await this.tryLoadModel(modelId, useGPU);
        } catch (error) {
            if (revision !== this.revision) throw error;
            // If GPU failed and we can retry with CPU
            if (useGPU && isGPUError(error) && this.settingsService) {
                log.info("GPU failed, retrying with CPU...");
                new Notice("GPU failed, retrying with CPU...", 3000);
                
                try {
                    const result = await this.tryLoadModel(modelId, false);
                    
                    // Show modal to ask user about disabling GPU setting
                    this.showGPUSettingModal();
                    
                    return result;
                } catch (cpuError) {
                    // Disposed or replaced during the retry: a cancellation,
                    // not a load failure to report to the user.
                    if (revision !== this.revision) throw cpuError;
                    log.error("CPU fallback also failed:", cpuError);
                    handleEmbeddingLoadError(cpuError, {
                        providerName: "Transformers",
                        errorSubject: this.modelError$,
                        customPatterns: TRANSFORMERS_ERROR_PATTERNS,
                    });
                }
            } else {
                log.error("Failed to load Transformers model:", error);
                handleEmbeddingLoadError(error, {
                    providerName: "Transformers",
                    errorSubject: this.modelError$,
                    customPatterns: TRANSFORMERS_ERROR_PATTERNS,
                });
            }
        }
    }

    private async tryLoadModel(modelId: string, useGPU: boolean): Promise<ModelInfo> {
        this.session?.close();
        const session = new IdleResource<LoadedWorker>(
            async () => {
                const manager = new WorkerManager<TransformersWorker>("TransformersWorker");
                try {
                    const worker = await manager.initialize(InlineWorker);
                    const info = await worker.handleLoad(
                        modelId,
                        Comlink.proxy((progress: number) => {
                            this.downloadProgress$.next(progress);
                        }),
                        useGPU
                    );
                    return { manager, worker, info };
                } catch (error) {
                    await manager.dispose();
                    throw error;
                }
            },
            ({ manager }) => {
                logRejection(manager.dispose(), "dispose idle Transformers worker");
            },
            useGPU ? GPU_IDLE_MS : null
        );
        this.session = session;
        this.sessionUsesGPU = useGPU;
        this.canReplaceWorker = true;
        const response = await session.run(async ({ info }) => info);
        if (this.session !== session) throw new Error("Transformers model load was cancelled");
        log.info("Transformers model loaded", response);

        this.modelId = modelId;
        this.vectorSize = response.vectorSize;
        this.maxTokens = response.maxTokens;

        return {
            vectorSize: response.vectorSize,
            maxTokens: response.maxTokens,
        };
    }

    private showGPUSettingModal(): void {
        if (!this.settingsService) return;

        // We need the app instance for the modal, but we don't have direct access
        // Let's use a different approach - we'll add this to the global window temporarily
        const settingsService = this.settingsService;
        const modal = new GPUSettingModal(
            // Obsidian exposes the App instance as a window global; this
            // provider is created without a reference to it.
            (window as unknown as { app: App }).app,
            async () => {
                await settingsService.update({ useGPU: false });
            }
        );
        modal.open();
    }

    async unloadModel(): Promise<void> {
        this.revision++;
        this.session?.close();
        this.session = null;
        this.modelId = null;
        this.vectorSize = null;
        this.maxTokens = null;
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
        this.modelBusy$.next(true);
        try {
            return await this.runLoaded(({ worker }) => worker.handleEmbed(text));
        } finally {
            this.modelBusy$.next(false);
        }
    }

    async embedTexts(texts: string[]): Promise<number[][]> {
        this.modelBusy$.next(true);
        try {
            return await this.runLoaded(({ worker }) => worker.handleEmbedBatch(texts));
        } finally {
            this.modelBusy$.next(false);
        }
    }

    async countTokens(text: string): Promise<number> {
        return await this.runLoaded(({ worker }) => worker.handleCountToken(text));
    }

    /**
     * Runs a model request; a failing GPU worker is replaced once and the
     * request repeated. After a GPU process restart the old worker's WebGPU
     * device fails every call while a fresh worker works
     * (docs/builtin-idle-memory-spec.md). No second replacement before a
     * success, so a model that itself crashes the GPU is not restarted in a loop.
     */
    private async runLoaded<R>(operation: (loaded: LoadedWorker) => Promise<R>): Promise<R> {
        const session = this.loadedSession();
        let used: LoadedWorker | null = null;
        try {
            const result = await session.run((loaded) => {
                used = loaded;
                return operation(loaded);
            });
            if (this.session === session) this.canReplaceWorker = true;
            return result;
        } catch (error) {
            if (used === null || this.session !== session || !this.sessionUsesGPU || !this.canReplaceWorker) {
                throw error;
            }
            log.warn("Transformers GPU worker failed, restarting it once:", error);
            this.canReplaceWorker = false;
            session.discard(used);
            const result = await session.run(operation);
            if (this.session === session) this.canReplaceWorker = true;
            return result;
        }
    }

    private loadedSession(): IdleResource<LoadedWorker> {
        if (!this.session || !this.modelId) {
            throw new Error("Transformers model not loaded");
        }
        return this.session;
    }

    getVectorSize(): number {
        if (!this.vectorSize) {
            throw new Error("Transformers model not loaded");
        }
        return this.vectorSize;
    }

    getMaxTokens(): number {
        if (!this.maxTokens) {
            throw new Error("Transformers model not loaded");
        }
        return this.maxTokens;
    }

    isModelLoaded(): boolean {
        // A parked model remains logically ready; vector-only searches and
        // chunk sizing do not need to wake its worker.
        return this.session !== null && this.modelId !== null;
    }

    getCurrentModelId(): string | null {
        return this.modelId;
    }

    dispose(): void {
        this.revision++;
        this.session?.close();
        this.session = null;
        this.modelId = null;
        this.vectorSize = null;
        this.maxTokens = null;
    }

    setLogLevel(level: log.LogLevelDesc): void {
        const manager = this.session?.current?.manager;
        if (manager) logRejection(manager.updateLogLevel(level), "update worker log level");
    }

    /**
     * Transformers runs in a single Web Worker with sequential queue
     * Parallel file processing would not improve performance
     */
    supportsParallelProcessing(): boolean {
        return false;
    }

    /**
     * Transformers is a local model and doesn't need usage tracking
     */
    supportsUsageTracking(): boolean {
        return false;
    }
}
