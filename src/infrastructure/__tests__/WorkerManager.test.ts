import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Comlink so initialize() can resolve without a real worker round-trip.
// `wrap` returns a constructor whose instance resolves to a fake remote proxy
// carrying the releaseProxy symbol method.
const { releaseProxySymbol } = vi.hoisted(() => ({
    releaseProxySymbol: Symbol("releaseProxy"),
}));

vi.mock("comlink", () => ({
    releaseProxy: releaseProxySymbol,
    wrap: vi.fn((_rawWorker: unknown) => {
        // Return a fake "WorkerWrapper" constructor.
        return function WorkerWrapper() {
            return Promise.resolve({
                [releaseProxySymbol]: vi.fn(),
            });
        };
    }),
}));

import * as Comlink from "comlink";
import { ResourceReleasedError } from "../IdleResource";
import { WorkerManager } from "../WorkerManager";

// Minimal fake Worker that records terminate() calls.
function createFakeWorkerClass() {
    const terminate = vi.fn();
    class FakeWorker {
        terminate = terminate;
        postMessage = vi.fn();
        addEventListener = vi.fn();
        removeEventListener = vi.fn();
    }
    return { FakeWorker, terminate };
}

describe("WorkerManager worker lifecycle (issue #8 — built-in model memory leak)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("terminates the underlying worker thread on dispose()", async () => {
        const { FakeWorker, terminate } = createFakeWorkerClass();
        const manager = new WorkerManager("TestWorker");

        await manager.initialize(FakeWorker as unknown as new () => Worker);
        expect(terminate).not.toHaveBeenCalled();

        await manager.dispose();

        // The raw worker thread (which holds the ML model) must be terminated,
        // otherwise repeated plugin reloads accumulate live workers in memory.
        expect(terminate).toHaveBeenCalledTimes(1);
    });

    it("terminates the previous worker when re-initialized", async () => {
        const { FakeWorker, terminate } = createFakeWorkerClass();
        const manager = new WorkerManager("TestWorker");

        await manager.initialize(FakeWorker as unknown as new () => Worker);
        await manager.initialize(FakeWorker as unknown as new () => Worker);

        // Re-initializing disposes the prior worker, which must terminate it.
        expect(terminate).toHaveBeenCalledTimes(1);

        await manager.dispose();
        expect(terminate).toHaveBeenCalledTimes(2);
    });

    it("rejects initialization when the worker is disposed before its constructor replies", async () => {
        const { FakeWorker, terminate } = createFakeWorkerClass();
        const manager = new WorkerManager("TestWorker");
        let constructorStarted!: () => void;
        const started = new Promise<void>((resolve) => { constructorStarted = resolve; });
        vi.mocked(Comlink.wrap).mockImplementationOnce(() => {
            return function WorkerWrapper() {
                constructorStarted();
                return new Promise(() => {});
            } as never;
        });

        const initialization = manager.initialize(FakeWorker as unknown as new () => Worker);
        const result = initialization.catch((error: unknown) => error);
        await started;
        await manager.dispose();

        expect(terminate).toHaveBeenCalledOnce();
        const outcome = await Promise.race([
            result,
            new Promise((resolve) => setTimeout(() => resolve("still pending"), 30)),
        ]);
        expect(outcome).toBeInstanceOf(ResourceReleasedError);
        expect(manager.isInitialized()).toBe(false);
    });

    it("keeps the new proxy when the replaced constructor replies late", async () => {
        const { FakeWorker, terminate } = createFakeWorkerClass();
        const manager = new WorkerManager("TestWorker");
        let finishOld!: (proxy: object) => void;
        const oldReply = new Promise<object>((resolve) => { finishOld = resolve; });
        vi.mocked(Comlink.wrap).mockImplementationOnce(() => {
            return function WorkerWrapper() { return oldReply; } as never;
        });
        const old = manager.initialize(FakeWorker as unknown as new () => Worker);
        const rejected = expect(old).rejects.toBeInstanceOf(ResourceReleasedError);
        const current = await manager.initialize(FakeWorker as unknown as new () => Worker);
        finishOld({ [releaseProxySymbol]: vi.fn() });
        await rejected;
        expect(manager.getWorker()).toBe(current);
        expect(terminate).toHaveBeenCalledOnce();
        await manager.dispose();
        expect(terminate).toHaveBeenCalledTimes(2);
    });

    it("rejects initialization while the initial log level request is pending", async () => {
        const { FakeWorker, terminate } = createFakeWorkerClass();
        const manager = new WorkerManager("TestWorker");
        let logStarted!: () => void;
        const started = new Promise<void>((resolve) => { logStarted = resolve; });
        vi.mocked(Comlink.wrap).mockImplementationOnce(() => {
            return function WorkerWrapper() {
                return Promise.resolve({
                    [releaseProxySymbol]: vi.fn(),
                    setLogLevel: () => {
                        logStarted();
                        return new Promise(() => {});
                    },
                });
            } as never;
        });
        const initialization = manager.initialize(FakeWorker as unknown as new () => Worker);
        const result = initialization.catch((error: unknown) => error);
        await started;
        await manager.dispose();
        const outcome = await Promise.race([
            result,
            new Promise((resolve) => setTimeout(() => resolve("still pending"), 30)),
        ]);
        expect(outcome).toBeInstanceOf(ResourceReleasedError);
        expect(terminate).toHaveBeenCalledOnce();
    });

    it("refuses a follow-up request bound to a proxy that a newer initialization replaced", async () => {
        const { FakeWorker } = createFakeWorkerClass();
        const manager = new WorkerManager<object>("TestWorker");
        const old = await manager.initialize(FakeWorker as unknown as new () => Worker);
        const current = await manager.initialize(FakeWorker as unknown as new () => Worker);
        const task = vi.fn(async (worker: unknown) => worker);

        await expect(manager.run(task, old)).rejects.toBeInstanceOf(ResourceReleasedError);
        expect(task).not.toHaveBeenCalled();

        await expect(manager.run(task, current)).resolves.toBe(current);
        expect(task).toHaveBeenCalledOnce();
        await manager.dispose();
    });

});
