import { afterEach, describe, expect, it, vi } from "vitest";
import { IdleResource, ResourceReleasedError } from "../IdleResource";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe("IdleResource", () => {
    it("releases after idle and shares one reload between concurrent callers", async () => {
        vi.useFakeTimers();
        let created = 0;
        const destroyed: number[] = [];
        const resource = new IdleResource(async () => ++created, (id) => destroyed.push(id), 60_000);
        expect(await resource.run(async (id) => id)).toBe(1);
        await vi.advanceTimersByTimeAsync(59_999);
        expect(destroyed).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(destroyed).toEqual([1]);
        expect(await Promise.all([
            resource.run(async (id) => id),
            resource.run(async (id) => id),
        ])).toEqual([2, 2]);
        resource.close();
        expect(destroyed).toEqual([1, 2]);
    });

    it("waits until the last overlapping operation settles before starting idle", async () => {
        vi.useFakeTimers();
        const first = deferred<void>();
        const second = deferred<void>();
        const destroy = vi.fn();
        const resource = new IdleResource(async () => ({}), destroy, 60_000);
        const a = resource.run(() => first.promise);
        const b = resource.run(() => second.promise);
        await vi.advanceTimersByTimeAsync(120_000);
        first.resolve();
        await a;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(destroy).not.toHaveBeenCalled();
        second.resolve();
        await b;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(destroy).toHaveBeenCalledOnce();
    });

    it("cancels an old timer when a new operation starts", async () => {
        vi.useFakeTimers();
        const destroy = vi.fn();
        const resource = new IdleResource(async () => ({}), destroy, 60_000);
        await resource.run(async () => undefined);
        await vi.advanceTimersByTimeAsync(59_000);
        const work = deferred<void>();
        const running = resource.run(() => work.promise);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(destroy).not.toHaveBeenCalled();
        work.resolve();
        await running;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(destroy).toHaveBeenCalledOnce();
    });

    it("does not idle-release CPU resources", async () => {
        vi.useFakeTimers();
        const destroy = vi.fn();
        const resource = new IdleResource(async () => ({}), destroy, null);
        await resource.run(async () => undefined);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(destroy).not.toHaveBeenCalled();
        resource.close();
        expect(destroy).toHaveBeenCalledOnce();
    });

    it("destroys a resource whose creation finishes after close", async () => {
        const loading = deferred<number>();
        const destroy = vi.fn();
        const resource = new IdleResource(() => loading.promise, destroy, 60_000);
        const running = resource.run(async (id) => id);
        const rejected = expect(running).rejects.toThrow("Resource is closed");
        resource.close();
        loading.resolve(42);
        await rejected;
        expect(resource.current).toBeNull();
        expect(destroy).toHaveBeenCalledExactlyOnceWith(42);
        await expect(resource.run(async () => undefined)).rejects.toThrow("Resource is closed");
    });

    it("retries a failed creation and schedules release after a failed operation", async () => {
        vi.useFakeTimers();
        let attempts = 0;
        const destroy = vi.fn();
        const resource = new IdleResource(async () => {
            if (++attempts === 1) throw new Error("load failed");
            return 42;
        }, destroy, 60_000);
        await expect(resource.run(async (id) => id)).rejects.toThrow("load failed");
        await expect(resource.run(async () => { throw new Error("inference failed"); }))
            .rejects.toThrow("inference failed");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(destroy).toHaveBeenCalledExactlyOnceWith(42);
        expect(attempts).toBe(2);
    });
});

describe("IdleResource operations on a destroyed resource", () => {
    it("rejects operations still running when the resource is closed or discarded", async () => {
        const never = () => new Promise<never>(() => {});
        const closing = new IdleResource(async () => 1, vi.fn(), 60_000);
        const onClosed = closing.run(never);
        await vi.waitFor(() => expect(closing.current).toBe(1));
        closing.close();
        await expect(onClosed).rejects.toThrow("Resource is closed");
        await expect(onClosed).rejects.toBeInstanceOf(ResourceReleasedError);

        const discarding = new IdleResource(async () => 2, vi.fn(), 60_000);
        const onDiscarded = discarding.run(never);
        await vi.waitFor(() => expect(discarding.current).toBe(2));
        discarding.discard(2);
        await expect(onDiscarded).rejects.toThrow("Resource was released");
        expect(await discarding.run(async (id) => id)).toBe(2);
    });
});
