import { NoteChangeQueue } from "@/infrastructure/noteChangeQueue";
import { afterEach, describe, expect, it } from "vitest";
import { NoteIndexingLoop } from "../NoteIndexingLoop";

// The loop waits for every change of a pass before polling again, so one
// change whose processing never settles (a hung embedding call) stops the
// whole queue, not only that note (indexing-status spec §4.8).
describe("NoteIndexingLoop with a change that never finishes", () => {
    let loop: NoteIndexingLoop | null = null;
    afterEach(() => loop?.stop());

    function queueOf(paths: string[]) {
        const queue = new NoteChangeQueue(
            {} as never, {} as never, {} as never, {} as never, {} as never
        );
        queue.enqueue(paths.map((path) => ({ path, reason: "modified" as const })));
        return queue;
    }
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it("control: the same queue drains when nothing hangs", async () => {
        const queue = queueOf(["hung.md", "a.md", "b.md"]);
        const processed: string[] = [];
        loop = new NoteIndexingLoop(
            queue,
            async (change) => {
                processed.push(change.path);
            },
            () => false,
            () => {}
        );
        loop.start();
        await pause(50);
        expect(processed).toEqual(["hung.md", "a.md", "b.md"]);
        expect(queue.getFileChangeCount()).toBe(0);
    });

    it("stops every later note in the queue", async () => {
        const queue = queueOf(["hung.md", "a.md", "b.md"]);
        const processed: string[] = [];
        loop = new NoteIndexingLoop(
            queue,
            (change) => {
                processed.push(change.path);
                return change.path === "hung.md"
                    ? new Promise<void>(() => {})
                    : Promise.resolve();
            },
            () => false, // one change per pass, as with the built-in model
            () => {}
        );
        loop.start();
        await pause(50);
        expect(processed).toEqual(["hung.md"]);
        expect(queue.getFileChangeCount()).toBe(2);
    });

    it("stays stopped when the loop is restarted", async () => {
        const queue = queueOf(["hung.md", "a.md"]);
        const processed: string[] = [];
        loop = new NoteIndexingLoop(
            queue,
            (change) => {
                processed.push(change.path);
                return change.path === "hung.md"
                    ? new Promise<void>(() => {})
                    : Promise.resolve();
            },
            () => false,
            () => {}
        );
        loop.start();
        await pause(20);
        // A restart (model reload) waits for the old pass first.
        loop.stop();
        loop.start();
        await pause(50);
        expect(processed).toEqual(["hung.md"]);
    });
});
