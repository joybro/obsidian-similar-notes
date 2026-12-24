import { SimilarNote } from "@/domain/model/SimilarNote";
import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteChange } from "@/infrastructure/noteChangeQueue";
import { TFile } from "obsidian";
import { EMPTY, Subject } from "rxjs";
import { describe, expect, test } from "vitest";
import { NoteIndexingService } from "../NoteIndexingService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

/**
 * The real panel coordinator and the real indexing service over an index held
 * in memory. A note is similar to the notes indexed with the same first word;
 * `model` stands for the embedding model and changes which notes are similar.
 */
function setup(contents: Record<string, string>) {
    const files = new Map<string, TFile>();
    const text = new Map<string, string>();
    const write = (path: string, content: string) => {
        const file = files.get(path) ?? Object.assign(new TFile(path), { stat: { mtime: 0, ctime: 0, size: 1 } });
        file.stat.mtime++;
        files.set(path, file);
        text.set(path, content);
    };
    const indexed = new Map<string, string>();
    let model = "first word";
    const keyOf = (content: string) => content.split(" ")[model === "first word" ? 0 : 1];
    let active: TFile | null = null;
    let searches = 0;

    const vault = { getFileByPath: (path: string) => files.get(path) ?? null };
    const notes = {
        findByPath: async (path: string) =>
            files.has(path) ? { path, title: path, content: text.get(path)!, links: [] } : null,
        findByFile: async (file: TFile) => ({ path: file.path, title: file.basename, content: text.get(file.path)!, links: [] }),
        getLinkedPaths: async () => [],
    };
    const settings = {
        get: () => ({
            modelProvider: "builtin",
            minSimilarityThreshold: 0,
            sidebarResultCount: 5,
            bottomResultCount: 5,
            includeFrontmatter: false,
            excludeRegexPatterns: [],
        }),
        getNewSettingsObservable: () => new Subject(),
    };
    const finder = {
        findSimilarNotesWithStatus: async (note: { path: string; content: string }) => {
            searches++;
            const own = indexed.get(note.path) ?? keyOf(note.content);
            const found = [...indexed].filter(([path, key]) => path !== note.path && key === own);
            return { notes: found.map(([path]) => new SimilarNote(path, path, 0.9, "body", "source")), status: "ok" };
        },
    };
    const coordinator = new SimilarNoteCoordinator(vault as never, notes, finder as never, settings as never);
    const chunks = {
        replaceByPath: async (path: string) => void indexed.set(path, keyOf(text.get(path)!)),
        removeByPath: async (path: string) => void indexed.delete(path),
        getByPath: async (path: string) => (indexed.has(path) ? [{}] : []),
        count: async () => indexed.size,
    };
    const hashes = new Map<string, string>();
    const service = new NoteIndexingService(
        notes,
        chunks as never,
        {
            getReadyChanges$: () => EMPTY,
            getFileChangeCount: () => 0,
            holdFiltered: () => {},
            contentPatterns: () => [],
            getIndexableTextHash: (path: string) => hashes.get(path),
            clearIndexableTextHash: async (path: string) => void hashes.delete(path),
            markNoteChangeProcessed: async (change: NoteChange, hash?: string) => {
                if (hash) hashes.set(change.path, hash);
            },
        } as never,
        { split: async (note: { path: string; content: string }) => [new NoteChunk(note.path, note.path, note.content, 0, 1, [])] } as never,
        { embedTexts: async (texts: string[]) => texts.map(() => [1]), supportsParallelProcessing: () => false } as never,
        coordinator,
        settings as never,
        { vault, workspace: { getActiveFile: () => active } } as never,
        { get: () => undefined, set: async () => {}, delete: async () => {} } as never
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const index = async (path: string, change: Partial<NoteChange> = {}) => {
        const process = (service as unknown as { processChange: (c: NoteChange) => Promise<unknown> }).processChange.bind(service);
        await process({ path, reason: "modified", mtime: files.get(path)?.stat.mtime, ...change });
        await settle();
    };
    let rows: string[] = [];
    coordinator.getNoteBottomViewModelObservable().subscribe((view) => {
        rows = view.similarNoteEntries.map((entry) => entry.file.path);
    });
    return {
        write,
        index,
        remove: (path: string) => void files.delete(path),
        open: async (path: string) => {
            active = files.get(path)!;
            await coordinator.onFileOpen(active);
        },
        rows: () => rows,
        searches: () => searches,
        useOtherModel: () => (model = "second word"),
        start: async () => {
            for (const [path, content] of Object.entries(contents)) {
                write(path, content);
                await index(path);
            }
        },
    };
}

const NOTES = {
    "a.md": "coffee water",
    "b.md": "coffee beans",
    "c.md": "music water",
};

describe("coming back to a note shows a list from the index as it is now", () => {
    test("a similar note written since the last visit is in the list", async () => {
        const t = setup(NOTES);
        await t.start();
        await t.open("a.md");
        expect(t.rows()).toEqual(["b.md"]);
        t.write("new.md", "coffee log");
        await t.open("new.md");
        await t.index("new.md", { reason: "new" });
        await t.open("a.md");
        expect(t.rows()).toEqual(["b.md", "new.md"]);
    });

    test("an edit indexed after leaving and coming back is searched again", async () => {
        const t = setup(NOTES);
        await t.start();
        await t.open("a.md");
        t.write("a.md", "music water");
        // Away and back before the edit is indexed: found with the old vectors.
        await t.open("b.md");
        await t.open("a.md");
        expect(t.rows()).toEqual(["b.md"]);
        await t.index("a.md");
        expect(t.rows()).toEqual(["c.md"]);
    });

    test("notes indexed again with another model get lists from that model", async () => {
        const t = setup(NOTES);
        await t.start();
        await t.open("a.md");
        expect(t.rows()).toEqual(["b.md"]);
        t.useOtherModel();
        for (const path of Object.keys(NOTES)) await t.index(path, { forceReindex: true });
        await t.open("b.md");
        await t.open("a.md");
        expect(t.rows()).toEqual(["c.md"]);
    });

    test("a note that lost its text since is no longer in the list", async () => {
        const t = setup(NOTES);
        await t.start();
        await t.open("a.md");
        t.write("b.md", "");
        await t.open("c.md");
        await t.index("b.md");
        await t.open("a.md");
        expect(t.rows()).toEqual([]);
    });

    test("while the index has not changed, going back and forth does not search again", async () => {
        const t = setup(NOTES);
        await t.start();
        await t.open("a.md");
        await t.open("b.md");
        expect(t.searches()).toBe(2);
        // Saved without a change to the indexed text: nothing new to find.
        await t.index("b.md");
        await t.open("a.md");
        await t.open("b.md");
        expect(t.searches()).toBe(2);
    });
});
