import * as Comlink from "comlink";
import log from "loglevel";
import { ResourceReleasedError } from "./IdleResource";

/**
 * Manages the lifecycle of web workers with Comlink integration.
 * Provides a unified interface for creating, managing, and disposing workers.
 */
export class WorkerManager<T> {
    private worker: Comlink.Remote<T> | null = null;
    // The raw Worker instance must be retained so we can terminate() it.
    // Releasing only the Comlink proxy leaves the worker thread (and the
    // multi-GB ML model / WASM heap it holds) alive — the root cause of #8.
    private rawWorker: Worker | null = null;
    private workerName: string;
    // Rejecters of requests sent through run(). A terminated worker never
    // answers, and Comlink drops its pending listeners on release, so these
    // would otherwise stay pending forever.
    private inFlight = new Set<(error: Error) => void>();

    constructor(workerName: string) {
        this.workerName = workerName;
    }

    /**
     * Initialize a new worker instance
     * @param WorkerConstructor The worker constructor (e.g., InlineWorker)
     * @returns The initialized worker proxy
     */
    async initialize(WorkerConstructor: new () => Worker): Promise<Comlink.Remote<T>> {
        // Clean up existing worker if any
        this.releaseWorker();

        const rawWorker = new WorkerConstructor();
        this.rawWorker = rawWorker;
        // The worker exposes its class, so the wrapped proxy is a remote constructor.
        const WorkerWrapper = Comlink.wrap<new () => T>(rawWorker);
        // Comlink can't resolve Remote<new () => T> for a generic T, so name the result.
        const proxy = await this.track(() => new WorkerWrapper()) as Comlink.Remote<T>;
        if (this.rawWorker !== rawWorker) {
            throw new ResourceReleasedError(`${this.workerName} was replaced`);
        }
        this.worker = proxy;
        
        log.info(`${this.workerName} initialized`, this.worker);
        
        if (!this.worker) {
            throw new Error(`${this.workerName} not initialized`);
        }

        // Set log level if the worker supports it
        const worker = this.worker as unknown as { setLogLevel?: (level: log.LogLevelDesc) => Promise<void> };
        if (worker.setLogLevel && typeof worker.setLogLevel === 'function') {
            await this.track(() => worker.setLogLevel!(log.getLevel())).catch((err: unknown) => {
                if (err instanceof ResourceReleasedError) throw err;
                log.error(`Failed to set log level on ${this.workerName}`, err);
            });
        }

        if (this.rawWorker !== rawWorker) {
            throw new ResourceReleasedError(`${this.workerName} was replaced`);
        }
        return proxy;
    }

    /**
     * Get the current worker instance
     * @throws Error if worker is not initialized
     */
    getWorker(): Comlink.Remote<T> {
        if (!this.worker) {
            throw new Error(`${this.workerName} not initialized`);
        }
        return this.worker;
    }

    /**
     * Send a request to the current worker. The returned promise rejects with
     * ResourceReleasedError if the worker is disposed or replaced before it
     * answers. An expected proxy binds a follow-up request to the worker
     * that was initialized for it.
     */
    run<R>(task: (worker: Comlink.Remote<T>) => Promise<R>, expectedWorker?: Comlink.Remote<T>): Promise<R> {
        if (expectedWorker && this.worker !== expectedWorker) {
            return Promise.reject(new ResourceReleasedError(`${this.workerName} was replaced`));
        }
        const worker = this.getWorker();
        return this.track(() => task(worker));
    }

    private track<R>(task: () => Promise<R>): Promise<R> {
        return new Promise<R>((resolve, reject) => {
            this.inFlight.add(reject);
            const response = (async () => task())();
            void response
                .then(resolve, reject)
                .finally(() => this.inFlight.delete(reject));
        });
    }

    /**
     * Check if worker is initialized
     */
    isInitialized(): boolean {
        return this.worker !== null;
    }

    /**
     * Ensure worker is initialized, throw error if not
     */
    ensureInitialized(): void {
        if (!this.worker) {
            throw new Error(`${this.workerName} not initialized`);
        }
    }

    /**
     * Update log level on the worker
     */
    async updateLogLevel(level: log.LogLevelDesc): Promise<void> {
        if (this.worker) {
            const worker = this.worker as unknown as { setLogLevel?: (level: log.LogLevelDesc) => Promise<void> };
            if (worker.setLogLevel && typeof worker.setLogLevel === 'function') {
                await worker.setLogLevel(level).catch((err: unknown) =>
                    log.error(`Failed to set log level on ${this.workerName}`, err)
                );
            }
        }
    }

    /**
     * Dispose the worker and clean up resources
     */
    async dispose(): Promise<void> {
        this.releaseWorker();
    }

    private releaseWorker(): void {
        if (!this.worker && !this.rawWorker) {
            return;
        }

        try {
            // Release the Comlink proxy (cleans up message listeners)
            if (this.worker && this.worker[Comlink.releaseProxy]) {
                this.worker[Comlink.releaseProxy]();
            }
        } catch (error) {
            log.error(`Error releasing ${this.workerName} proxy:`, error);
        }

        // Terminate the worker thread itself. This is what actually reclaims
        // the model / WASM / WebGPU memory held inside the worker realm —
        // releasing the proxy alone does not (issue #8).
        if (this.rawWorker) {
            this.rawWorker.terminate();
            this.rawWorker = null;
        }

        this.worker = null;
        const pending = [...this.inFlight];
        this.inFlight.clear();
        const error = new ResourceReleasedError(`${this.workerName} was disposed`);
        for (const reject of pending) reject(error);
        log.info(`${this.workerName} disposed`);
    }
}