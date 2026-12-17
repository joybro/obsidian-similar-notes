import { describe, expect, it, vi } from "vitest";

// Load the real worker module and capture the class it exposes.
const exposed = vi.hoisted(() => {
    (globalThis as Record<string, unknown>).__IS_TEST__ = "false";
    return { cls: null as null | (new () => Record<string, unknown>) };
});
vi.mock("comlink", () => ({
    expose: (cls: new () => Record<string, unknown>) => { exposed.cls = cls; },
}));
await import("../transformers.worker");

interface QueueWorker {
    extractor: unknown;
    handleEmbed(text: string): Promise<number[]>;
    handleEmbedBatch(texts: string[]): Promise<number[][]>;
}

function workerWith(extractor: (input: string | string[]) => Promise<unknown>): QueueWorker {
    const worker = new exposed.cls!() as unknown as QueueWorker;
    worker.extractor = extractor;
    return worker;
}

describe("TransformersWorker request queue", () => {
    it("runs later requests after one request fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        let calls = 0;
        const worker = workerWith(async (input) => {
            if (++calls === 1) throw new Error("first request failed");
            const texts = typeof input === "string" ? [input] : input;
            return { tolist: () => texts.map(() => [1, 2]), dispose: () => {} };
        });
        await expect(worker.handleEmbed("a")).rejects.toThrow("first request failed");
        await expect(worker.handleEmbed("b")).resolves.toEqual([1, 2]);
        await expect(worker.handleEmbedBatch(["c", "d"])).resolves.toEqual([[1, 2], [1, 2]]);
    });
});
