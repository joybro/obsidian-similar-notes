import { NoteChangeQueue, type NoteChange } from "@/infrastructure/noteChangeQueue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showNoteErrorNotice } from "@/utils/errorHandling";
import { NoteIndexingService } from "../NoteIndexingService";

vi.mock("@/utils/errorHandling", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    showNoteErrorNotice: vi.fn(),
}));

// The real one awaits crypto.subtle, which fake timers do not wait for.
vi.mock("@/utils/indexableTextHash", () => ({
    computeIndexableTextHash: async (text: string) => `hash of ${text}`,
}));

// indexing-status spec §3, "Pause after a server failure": the real queue,
// loop and attempts machinery, with a model server that fails on a schedule.
describe("indexing pauses while the model server refuses or fails", () => {
    const errored = new Map<string, { error: string; attempts: number }>();
    const indexed: string[] = [];
    let requests: number[] = [];
    let service: NoteIndexingService;
    let queue: NoteChangeQueue;
    let answer: (path: string) => Error | null;
    let parallel = true;

    beforeEach(() => {
        vi.useFakeTimers();
        errored.clear();
        indexed.length = 0;
        requests = [];
        parallel = true;
        const store = {
            get: (path: string) => errored.get(path),
            set: async (path: string, entry: { error: string; attempts: number }) => {
                errored.set(path, entry);
            },
            delete: async (path: string) => {
                errored.delete(path);
            },
        };
        const mtimes = {
            getIndexableTextHash: () => undefined,
            clearIndexableTextHash: async () => {},
            setMetadata: async (path: string) => {
                indexed.push(path);
            },
        };
        queue = new NoteChangeQueue(
            {} as never, {} as never, mtimes as never,
            { get: () => ({ excludeRegexPatterns: [] }) } as never, store as never
        );
        service = new NoteIndexingService(
            { findByPath: async (path: string) => ({ path, title: path, content: `text of ${path}` }) } as never,
            { replaceByPath: async () => {}, count: async () => 0 } as never,
            queue,
            { split: async (note: { path: string }) => [{ content: note.path, withEmbedding: () => ({}) }] } as never,
            {
                supportsParallelProcessing: () => parallel,
                embedTexts: async (texts: string[]) => {
                    requests.push(Date.now());
                    const error = answer(texts[0]);
                    if (error) throw error;
                    return texts.map(() => [1]);
                },
            } as never,
            { dropCachedLists: () => undefined } as never,
            { get: () => ({}) } as never,
            { workspace: { getActiveFile: () => null }, vault: { getFileByPath: () => null } } as never,
            store as never
        );
    });
    afterEach(() => {
        service.stopLoop();
        vi.useRealTimers();
    });

    const notes = (n: number): NoteChange[] =>
        Array.from({ length: n }, (_, i) => ({ path: `n${i}.md`, reason: "new" as const, mtime: 1 }));
    /** Fails every request for `ms` from now on, then answers. */
    const failFor = (ms: number, message: string) => {
        const end = Date.now() + ms;
        answer = () => (Date.now() < end ? new Error(message) : null);
    };

    it.each([
        ["a rate limit", "Failed to generate embeddings: 429. {\"error\":{\"code\":\"rate_limit_exceeded\"}}"],
        ["a usage limit", "Failed to generate embeddings: 429. {\"error\":{\"status\":\"RESOURCE_EXHAUSTED\"}}"],
        ["a server error", "Failed to generate embedding: HTTP 503. loading model"],
    ])("leaves no note errored after a minute of %s", async (_name, message) => {
        failFor(60_000, message);
        queue.enqueue(notes(40));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(180_000);
        expect([...errored.keys()]).toEqual([]);
        expect(new Set(indexed).size).toBe(40);
    });

    it("keeps one edited note through a minute without the server", async () => {
        failFor(60_000, "Failed to generate embedding: HTTP 503. busy");
        queue.enqueue(notes(1));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(180_000);
        expect([...errored.keys()]).toEqual([]);
        expect(indexed).toEqual(["n0.md"]);
        expect(showNoteErrorNotice).toHaveBeenLastCalledWith("n0.md", expect.any(Error), true);
    });

    it("waits 10 seconds after the first failed pass and a minute while nothing works", async () => {
        failFor(10 * 60_000, "Failed to generate embedding: 503. down");
        queue.enqueue(notes(40));
        const start = Date.now();
        service.startLoop();
        await vi.advanceTimersByTimeAsync(200_000);
        const passes = [...new Set(requests)].map((at) => at - start);
        expect(passes).toEqual([0, 10_000, 70_000, 130_000, 190_000]);
    });

    it("an edit during the pause does not cut it short", async () => {
        failFor(10 * 60_000, "Failed to generate embedding: 503. down");
        queue.enqueue(notes(5));
        const start = Date.now();
        service.startLoop();
        await vi.advanceTimersByTimeAsync(2_000);
        queue.enqueue([{ path: "edited.md", reason: "modified", mtime: 1 }]);
        await vi.advanceTimersByTimeAsync(7_000);
        expect([...new Set(requests)]).toEqual([start]);
    });

    it("an edit after the pause is indexed at once again", async () => {
        failFor(5_000, "Failed to generate embedding: 503. down");
        queue.enqueue(notes(1));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(10_100);
        expect(indexed).toEqual(["n0.md"]);
        queue.enqueue([{ path: "edited.md", reason: "modified", mtime: 1 }]);
        await vi.advanceTimersByTimeAsync(10);
        expect(indexed).toEqual(["n0.md", "edited.md"]);
    });

    it("starts again from the short pause after a request worked", async () => {
        parallel = false;
        const plan = [503, 503, 0, 503, 0];
        answer = () => {
            const status = plan.shift() ?? 0;
            return status ? new Error(`Failed to generate embedding: ${status}. down`) : null;
        };
        queue.enqueue(notes(2));
        const start = Date.now();
        service.startLoop();
        await vi.advanceTimersByTimeAsync(200_000);
        expect(requests.map((at) => at - start)).toEqual([0, 10_000, 70_000, 70_000, 80_000]);
    });

    it("a note the server always fails on still ends up errored, and the others are indexed", async () => {
        answer = (path) =>
            path.startsWith("n0") ? new Error("Failed to generate embedding: 500. too long") : null;
        queue.enqueue(notes(12));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(180_000);
        expect([...errored.keys()]).toEqual(["n0.md"]);
        expect(new Set(indexed).size).toBe(11);
    });

    it("does not pause for a failure waiting cannot fix", async () => {
        answer = () => new Error("Failed to generate embedding: 400. bad request");
        queue.enqueue(notes(2));
        const start = Date.now();
        service.startLoop();
        await vi.advanceTimersByTimeAsync(5);
        expect(errored.size).toBe(2);
        expect(requests.every((at) => at - start < 5)).toBe(true);
    });

    it("a loop stopped while the request is out starts no pause", async () => {
        answer = () => {
            service.stopLoop();
            return new Error("Failed to generate embedding: 503. down");
        };
        queue.enqueue(notes(1));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(5);
        expect(requests).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stopping the loop during the pause ends it, and a new start goes on at once", async () => {
        failFor(5_000, "Failed to generate embedding: 503. down");
        queue.enqueue(notes(1));
        service.startLoop();
        await vi.advanceTimersByTimeAsync(6_000);
        service.stopLoop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(requests).toHaveLength(1);
        service.startLoop();
        await vi.advanceTimersByTimeAsync(5);
        expect(indexed).toEqual(["n0.md"]);
    });
});
