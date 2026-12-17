import { afterEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
    // Load results for workers not created yet, consumed in creation order.
    // Number of upcoming handleEmbed calls (any worker) that reject.
    embedFailures: 0,
    pendingLoads: [] as Array<() => Promise<{ vectorSize: number; maxTokens: number }>>,
    workers: [] as Array<{
        disposed: boolean;
        handleLoad: ReturnType<typeof vi.fn>;
        handleEmbed: ReturnType<typeof vi.fn>;
        handleEmbedBatch: ReturnType<typeof vi.fn>;
        handleCountToken: ReturnType<typeof vi.fn>;
    }>,
}));

vi.mock("@/infrastructure/WorkerManager", () => ({
    WorkerManager: class {
        private worker = {
            disposed: false,
            handleLoad: vi.fn(async () => {
                const next = boundary.pendingLoads.shift();
                return next ? next() : { vectorSize: 3, maxTokens: 512 };
            }),
            handleEmbed: vi.fn(async () => {
                if (boundary.embedFailures > 0) {
                    boundary.embedFailures--;
                    throw new Error("Failed to execute 'createBuffer' on 'GPUDevice'");
                }
                return [1, 2, 3];
            }),
            handleEmbedBatch: vi.fn(async (texts: string[]) => texts.map(() => [1, 2, 3])),
            handleCountToken: vi.fn(async () => 7),
        };
        constructor() { boundary.workers.push(this.worker); }
        async initialize() { return this.worker; }
        async dispose() { this.worker.disposed = true; }
        async updateLogLevel() {}
    },
}));
vi.mock("../transformers.worker", () => ({ default: class {} }));
vi.mock("comlink", () => ({ proxy: (callback: unknown) => callback }));

import { TransformersEmbeddingProvider } from "../TransformersEmbeddingProvider";

afterEach(() => {
    boundary.workers.length = 0;
    boundary.pendingLoads.length = 0;
    boundary.embedFailures = 0;
    vi.useRealTimers();
});

describe("TransformersEmbeddingProvider idle lifecycle", () => {
    it("does not restore metadata or a worker after disposal during load", async () => {
        const provider = new TransformersEmbeddingProvider();
        const loading = provider.loadModel("example/model", { useGPU: true });
        let finish!: (value: { vectorSize: number; maxTokens: number }) => void;
        boundary.workers[0].handleLoad.mockImplementationOnce(() =>
            new Promise((resolve) => { finish = resolve; })
        );
        await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
        provider.dispose();
        const rejected = expect(loading).rejects.toThrow("closed");
        finish({ vectorSize: 3, maxTokens: 512 });
        await rejected;
        expect(boundary.workers[0].disposed).toBe(true);
        expect(provider.isModelLoaded()).toBe(false);
        expect(provider.getCurrentModelId()).toBeNull();
    });

    it("reports no load error when disposed during the CPU retry after a GPU failure", async () => {
        const settings = {} as ConstructorParameters<typeof TransformersEmbeddingProvider>[0];
        const provider = new TransformersEmbeddingProvider(settings);
        const errors: Array<string | null> = [];
        provider.getModelError$().subscribe((message) => errors.push(message));
        let finish!: (value: { vectorSize: number; maxTokens: number }) => void;
        boundary.pendingLoads.push(
            async () => { throw new Error("WebGPU device lost"); },
            () => new Promise((resolve) => { finish = resolve; }),
        );
        const loading = provider.loadModel("example/model", { useGPU: true });
        await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
        provider.dispose();
        const rejected = expect(loading).rejects.toThrow("closed");
        finish({ vectorSize: 3, maxTokens: 512 });
        await rejected;
        expect(errors).toEqual([null]);
        expect(provider.isModelLoaded()).toBe(false);
    });

    it("keeps metadata when parked and resumes the same GPU model for concurrent requests", async () => {
        vi.useFakeTimers();
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        await provider.embedTexts(["one", "two"]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(boundary.workers[0].disposed).toBe(true);
        expect(provider.isModelLoaded()).toBe(true);
        expect(provider.getCurrentModelId()).toBe("example/model");
        expect(provider.getVectorSize()).toBe(3);
        expect(provider.getMaxTokens()).toBe(512);
        expect(boundary.workers).toHaveLength(1);
        expect(await Promise.all([provider.embedText("query"), provider.countTokens("query")]))
            .toEqual([[1, 2, 3], 7]);
        expect(boundary.workers).toHaveLength(2);
        expect(boundary.workers[1].handleLoad).toHaveBeenCalledWith(
            "example/model", expect.any(Function), true
        );
        provider.dispose();
        expect(boundary.workers[1].disposed).toBe(true);
        expect(provider.isModelLoaded()).toBe(false);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(boundary.workers).toHaveLength(2);
        await expect(provider.embedText("query")).rejects.toThrow("not loaded");
    });

    it("retains CPU models across idle time and closes them on explicit unload", async () => {
        vi.useFakeTimers();
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: false });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(boundary.workers[0].disposed).toBe(false);
        await provider.unloadModel();
        expect(boundary.workers[0].disposed).toBe(true);
        expect(provider.isModelLoaded()).toBe(false);
        expect(provider.getCurrentModelId()).toBeNull();
    });

    it("does not terminate a running inference at the idle deadline", async () => {
        vi.useFakeTimers();
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        let finish!: (value: number[]) => void;
        boundary.workers[0].handleEmbed.mockImplementationOnce(() =>
            new Promise<number[]>((resolve) => { finish = resolve; })
        );
        const result = provider.embedText("query");
        await vi.advanceTimersByTimeAsync(120_000);
        expect(boundary.workers[0].disposed).toBe(false);
        finish([4, 5, 6]);
        expect(await result).toEqual([4, 5, 6]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(boundary.workers[0].disposed).toBe(true);
        provider.dispose();
    });
});

describe("TransformersEmbeddingProvider broken GPU worker", () => {
    it("replaces a GPU worker whose request fails and repeats the request once", async () => {
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        boundary.embedFailures = 1;
        await expect(provider.embedText("a")).resolves.toEqual([1, 2, 3]);
        expect(boundary.workers).toHaveLength(2);
        expect(boundary.workers[0].disposed).toBe(true);
        expect(boundary.workers[1].disposed).toBe(false);
        expect(provider.getCurrentModelId()).toBe("example/model");
        provider.dispose();
    });

    it("does not replace the worker again until a request succeeds", async () => {
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        boundary.embedFailures = 3;
        await expect(provider.embedText("a")).rejects.toThrow("createBuffer");
        expect(boundary.workers).toHaveLength(2);
        await expect(provider.embedText("b")).rejects.toThrow("createBuffer");
        expect(boundary.workers).toHaveLength(2);
        await expect(provider.embedText("c")).resolves.toEqual([1, 2, 3]);
        boundary.embedFailures = 1;
        await expect(provider.embedText("d")).resolves.toEqual([1, 2, 3]);
        expect(boundary.workers).toHaveLength(3);
        provider.dispose();
    });

    it("keeps a CPU worker when its request fails", async () => {
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: false });
        boundary.embedFailures = 1;
        await expect(provider.embedText("a")).rejects.toThrow("createBuffer");
        expect(boundary.workers).toHaveLength(1);
        expect(boundary.workers[0].disposed).toBe(false);
        provider.dispose();
    });
});

describe("TransformersEmbeddingProvider request on a worker it shuts down", () => {
    // A terminated worker never answers, so its pending call must be settled
    // by the provider; otherwise the indexing pass waiting on it never ends.
    const PENDING = Symbol("pending");
    async function settledWithin(promise: Promise<unknown>, ms: number) {
        const timeout = new Promise((resolve) => setTimeout(() => resolve(PENDING), ms));
        return Promise.race([promise.then(() => "resolved", () => "rejected"), timeout]);
    }
    const never = () => new Promise<number[][]>(() => {});

    it("rejects an in-flight batch when the provider is disposed", async () => {
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        boundary.workers[0].handleEmbedBatch.mockImplementationOnce(never);
        const batch = provider.embedTexts(["one", "two"]);
        await vi.waitFor(() => expect(boundary.workers[0].handleEmbedBatch).toHaveBeenCalled());
        provider.dispose();
        expect(boundary.workers[0].disposed).toBe(true);
        expect(await settledWithin(batch, 50)).toBe("rejected");
    });

    it("rejects a concurrent request when another request replaces the GPU worker", async () => {
        const provider = new TransformersEmbeddingProvider();
        await provider.loadModel("example/model", { useGPU: true });
        boundary.workers[0].handleEmbedBatch.mockImplementationOnce(never);
        const batch = provider.embedTexts(["one", "two"]);
        await vi.waitFor(() => expect(boundary.workers[0].handleEmbedBatch).toHaveBeenCalled());
        boundary.embedFailures = 1;
        await expect(provider.embedText("query")).resolves.toEqual([1, 2, 3]);
        expect(boundary.workers[0].disposed).toBe(true);
        expect(await settledWithin(batch, 50)).toBe("rejected");
        provider.dispose();
    });
});
