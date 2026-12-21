import type { Plugin } from "obsidian";
import { expect, test, vi } from "vitest";
import type MainPlugin from "../../main";
import { ReindexAllNotesCommand } from "../ReindexAllNotesCommand";

const shown: string[] = [];
vi.mock("obsidian", () => ({
    Notice: class {
        constructor(message: string) {
            shown.push(message);
        }
    },
}));
vi.mock("../../main", () => ({ default: class {} }));

async function runCommand(reindexResult: boolean): Promise<string[]> {
    shown.length = 0;
    let callback: (() => Promise<void>) | undefined;
    const plugin = { addCommand: (c: { callback: () => Promise<void> }) => (callback = c.callback) };
    const main = { reindexNotes: vi.fn(async () => reindexResult) };
    new ReindexAllNotesCommand(main as unknown as MainPlugin).register(plugin as unknown as Plugin);
    await callback?.();
    return [...shown];
}

test("reports the reindex as started when the model is loaded", async () => {
    expect(await runCommand(true)).toEqual([
        "Reindexing all notes...",
        "Reindexing started. Check status bar for progress.",
    ]);
});

// Provider still down: the load failure notice explains it; a "started"
// notice beside it would say the opposite (seen in the real app).
test("does not report a reindex as started when the model failed to load again", async () => {
    expect(await runCommand(false)).toEqual(["Reindexing all notes..."]);
});
