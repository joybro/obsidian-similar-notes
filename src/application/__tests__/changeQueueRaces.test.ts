import { deviceStorage } from "@/__mocks__/deviceStorage";
import "fake-indexeddb/auto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TFile } from "obsidian";
import { Note } from "@/domain/model/Note";
import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteChunkDTO } from "@/domain/model/NoteChunkDTO";
import { NoteChangeQueue, type NoteChange } from "@/infrastructure/noteChangeQueue";
import { computeIndexableTextHash } from "@/utils/indexableTextHash";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import { NoteIndexingService } from "../NoteIndexingService";
import { SettingsService } from "../SettingsService";

vi.mock("@/utils/errorHandling", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/errorHandling")>()),
    showNoteErrorNotice: vi.fn(),
}));

// Models the worker + IndexedDB round trip of removeByPath with a real delay.
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class ChunkRepository {
    rows: NoteChunk[] = [];
    removeDelayMs = 0;
    async getByPath(path: string) { return this.rows.filter((row) => row.path === path); }
    async removeByPath(path: string) {
        if (this.removeDelayMs) await tick(this.removeDelayMs);
        const before = this.rows.length;
        this.rows = this.rows.filter((row) => row.path !== path);
        return before !== this.rows.length;
    }
    async renamePath(oldPath: string, newPath: string) {
        if (!this.rows.some((row) => row.path === oldPath)) return false;
        this.rows = this.rows.map((row) => row.path === oldPath
            ? new NoteChunk(newPath, row.title, row.content, row.chunkIndex, row.totalChunks, row.embedding)
            : row);
        return true;
    }
    async replaceByPath(path: string, rows: NoteChunk[]) {
        this.rows = [...this.rows.filter((row) => row.path !== path), ...rows];
    }
    async count() { return this.rows.filter((row) => row.chunkIndex >= 0).length; }
}

function makeFile(path: string, mtime: number) {
    return Object.assign(new (TFile as unknown as { new(path: string): TFile })(path), {
        stat: { mtime, ctime: mtime, size: 10 },
    });
}

async function makeWorld(opts: {
    erroredEntries?: Record<string, { mtime?: number }>;
    storedMtime?: number;
    fileMtime?: number;
    excludeFolderPatterns?: string[];
    excludeRegexPatterns?: string[];
} = {}) {
    const body = "original body";
    const file = makeFile("A.md", opts.fileMtime ?? 2);
    const files = new Map([[file.path, { file, content: body }]]);
    const events = new Map<string, (file: TFile, oldPath?: string) => void>();
    const vault = {
        on: (name: string, callback: (file: TFile, oldPath?: string) => void) => {
            events.set(name, callback);
            return {};
        },
        offref: () => undefined,
        getMarkdownFiles: () => [...files.values()].map((entry) => entry.file),
        getFileByPath: (path: string) => files.get(path)?.file ?? null,
        getAbstractFileByPath: (path: string) => files.get(path)?.file ?? null,
        cachedRead: async (file: TFile) => files.get(file.path)?.content ?? "",
    };
    const metadata = new Map<string, { mtime: number; hash?: string }>([
        ["A.md", { mtime: opts.storedMtime ?? 2, hash: await computeIndexableTextHash(body) }],
    ]);
    const store = {
        getMTime: (path: string) => metadata.get(path)?.mtime,
        getIndexableTextHash: (path: string) => metadata.get(path)?.hash,
        getAllPaths: () => [...metadata.keys()],
        setMetadata: async (path: string, mtime: number, hash?: string) => { metadata.set(path, { mtime, hash }); },
        moveMetadata: async (oldPath: string, path: string, mtime: number, hash?: string) => {
            const previousHash = metadata.get(oldPath)?.hash;
            metadata.delete(oldPath);
            metadata.set(path, { mtime, hash: hash ?? previousHash });
        },
        deleteMTime: async (path: string) => { metadata.delete(path); },
        clearIndexableTextHash: async (path: string) => {
            const entry = metadata.get(path);
            if (entry) metadata.set(path, { mtime: entry.mtime });
        },
    };
    const errors = new Map<string, unknown>(Object.entries(opts.erroredEntries ?? {}));
    const errorStore = {
        get: (path: string) => errors.get(path),
        set: async (path: string, error: unknown) => { errors.set(path, error); },
        delete: async (path: string) => { errors.delete(path); },
        clear: async () => { errors.clear(); },
    };
    const values = { excludeFolderPatterns: opts.excludeFolderPatterns ?? [], excludeFrontmatterRules: [] as string[], excludeRegexPatterns: opts.excludeRegexPatterns ?? [], includeFrontmatter: false, indexingDelaySeconds: 1 };
    // What data.json holds, and the service that reads and writes it.
    let saved = JSON.stringify(values);
    const settings = new SettingsService({
        app: deviceStorage(),
        loadData: async () => JSON.parse(saved) as unknown,
        saveData: async (data: unknown) => { saved = JSON.stringify(data); },
    } as never);
    await settings.load();
    // Another device changes data.json, and Obsidian tells of it.
    const elsewhere = async (changed: Partial<typeof values>) => {
        await settings.save();
        saved = JSON.stringify({ ...JSON.parse(saved), ...changed });
        await settings.readChangesFromElsewhere();
    };
    const setRules = (changed: Partial<typeof values>) => { void settings.update(changed); };
    const frontmatter = new Map<string, Record<string, unknown>>();
    const cache = { getFileCache: (file: TFile) => ({ frontmatter: frontmatter.get(file.path) }) };
    const queue = new NoteChangeQueue(vault as never, cache as never, store as never, settings, errorStore as never);
    settings.getRulesChangedElsewhere$().subscribe(() => queue.releaseHeld());
    const repo = new ChunkRepository();
    repo.rows = [new NoteChunk("A.md", "A", body, 0, 1, [1, 2, 3]), NoteChunk.titleChunk("A.md", "A", 1, [4])];
    const embedding = {
        embedTexts: async (texts: string[]) => texts.map((text) => [text.length]),
        // Ollama / OpenAI / Gemini providers return true: the loop polls 5.
        supportsParallelProcessing: () => true,
    };
    const notes = { findByPath: async (path: string) => {
        const entry = files.get(path);
        return entry ? new Note(path, path.slice(0, -3), entry.content, []) : null;
    } };
    const splitter = { split: async (note: Note) => [new NoteChunk(note.path, note.title, note.content, 0, 1, [])] };
    const app = { vault, metadataCache: cache, workspace: { getActiveFile: () => null } };
    const service = new NoteIndexingService(notes as never, repo as never, queue, splitter as never, embedding as never, { dropCachedLists: () => undefined } as never, settings, app as never, errorStore as never);
    await queue.initialize();
    const process = (change: NoteChange) =>
        (service as unknown as { processChange: (change: NoteChange) => Promise<void> }).processChange(change);
    // Same shape as NoteIndexingLoop.run with a parallel-capable provider.
    const drainParallel = async () => {
        for (let i = 0; i < 30; i++) {
            const changes = queue.pollFileChanges(5);
            if (changes.length === 0) return;
            await Promise.allSettled(changes.map(process));
        }
        throw new Error("Queue did not drain");
    };
    // The app is closed, without the field being left, and opened again.
    const quit = async () => {
        queue.cleanup();
        await settings.load();
        await queue.initialize();
        await drainParallel();
    };
    return { file, files, events, metadata, repo, queue, process, drainParallel, errors, body, setRules, frontmatter, embedding, settings, quit, elsewhere };
}

afterEach(() => { vi.useRealTimers(); });

describe("change queue races", () => {
    test("a previously-indexed note that went terminal-Errored is not re-queued on restart when unchanged", async () => {
        // A.md was indexed at mtime 1, edited to mtime 2, and that edit failed
        // 3 times -> ErroredNoteStore { mtime: 2 }; the stored mtime stays 1
        // (stale-embedding decision). Restart with the file still at mtime 2.
        const w = await makeWorld({ storedMtime: 1, erroredEntries: { "A.md": { mtime: 2 } } });
        // Spec goal: "a terminally-errored note must not be blindly re-queued
        // on restart" (indexing-status spec §2).
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("a previously-indexed note edited after its terminal error is re-queued and its error cleared", async () => {
        // Errored at mtime 2, then edited offline to mtime 3: content changed,
        // so it gets a fresh attempt (same rule as a never-indexed note).
        const w = await makeWorld({ storedMtime: 1, fileMtime: 3, erroredEntries: { "A.md": { mtime: 2 } } });
        expect(w.queue.getFileChangeCount()).toBe(1);
        expect(w.errors.get("A.md")).toBeUndefined();
    });

    test("one poll never returns two changes for the same path", async () => {
        const w = await makeWorld();
        w.queue.enqueue([
            { path: "A.md", reason: "deleted" },
            { path: "B.md", reason: "new", mtime: 1 },
            { path: "A.md", reason: "new", mtime: 3 },
            { path: "C.md", reason: "new", mtime: 1 },
        ]);
        expect(w.queue.pollFileChanges(5).map((c) => `${c.reason}:${c.path}`)).toEqual(["deleted:A.md", "new:B.md"]);
        expect(w.queue.pollFileChanges(5).map((c) => `${c.reason}:${c.path}`)).toEqual(["new:A.md", "new:C.md"]);
    });

    test("a rename's source path counts as taken in the batch", async () => {
        const w = await makeWorld();
        w.queue.enqueue([
            { path: "B.md", reason: "renamed", oldPath: "A.md", mtime: 1 },
            { path: "A.md", reason: "new", mtime: 2 },
        ]);
        expect(w.queue.pollFileChanges(5).map((c) => c.path)).toEqual(["B.md"]);
        expect(w.queue.pollFileChanges(5).map((c) => c.path)).toEqual(["A.md"]);
    });

    test("delete then recreate with the same content in one parallel batch keeps the note indexed", async () => {
        const w = await makeWorld();
        w.repo.removeDelayMs = 20;
        // e.g. sync / git checkout / restore from .trash while the loop is busy:
        // both events land in the queue before the next poll.
        w.files.delete("A.md");
        w.events.get("delete")!(w.file);
        const recreated = makeFile("A.md", 3);
        w.files.set("A.md", { file: recreated, content: w.body });
        w.events.get("create")!(recreated);
        expect(w.queue.getFileChangeCount()).toBe(2);
        await w.drainParallel();
        const hasMeta = w.metadata.has("A.md");
        const bodyRows = w.repo.rows.filter((row) => row.path === "A.md" && row.chunkIndex >= 0);
        // Invariant: metadata (counted as Indexed, hash-skips future edits back
        // to this text) implies the note has rows in the index.
        expect({ hasMeta, bodyRows: bodyRows.length }).toEqual({ hasMeta: true, bodyRows: 1 });
    });

    test("(control) rename A->B->A round trip keeps the note's rows and metadata at A", async () => {
        const w = await makeWorld();
        const rename = (path: string) => {
            const oldPath = w.file.path;
            const entry = w.files.get(oldPath)!;
            w.files.delete(oldPath);
            w.file.path = path;
            w.file.basename = path.slice(0, -3);
            w.files.set(path, entry);
            w.events.get("rename")!(w.file, oldPath);
        };
        rename("B.md");
        rename("A.md");
        await w.drainParallel();
        expect([...new Set(w.repo.rows.map((row) => row.path))]).toEqual(["A.md"]);
        expect([...w.metadata.keys()]).toEqual(["A.md"]);
    });
});

describe("a rule typed while notes are being indexed", () => {
    const PATHS = ["B.md", "C.md", "cats/D.md"];
    async function indexingWorld() {
        vi.useFakeTimers();
        const w = await makeWorld();
        for (const path of PATHS) w.files.set(path, { file: makeFile(path, 2), content: `text of ${path}` });
        w.queue.enqueue(PATHS.map((path) => ({ path, reason: "new", mtime: 2 })));
        const drain = async () => {
            await vi.advanceTimersByTimeAsync(1000);
            w.queue.settleTypedRules();
            await w.drainParallel();
        };
        const indexed = () => [...new Set(w.repo.rows.map((row) => row.path))].sort();
        return { ...w, drain, indexed };
    }

    test("leaves out only what the finished path pattern excludes", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.drainParallel();
        // A.md was indexed before and is not waiting: a typed rule leaves it.
        expect(w.indexed()).toEqual(["A.md"]);
        w.setRules({ excludeFolderPatterns: ["**/cats/*"] });
        await w.drain();
        expect(w.indexed()).toEqual(["A.md", "B.md", "C.md"]);
        expect([...w.metadata.keys()].sort()).toEqual(["A.md", "B.md", "C.md"]);
    });

    test("leaves out only what the finished frontmatter rule excludes", async () => {
        const w = await indexingWorld();
        w.frontmatter.set("B.md", { tags: ["animal"] });
        w.frontmatter.set("C.md", { tags: ["noindex"] });
        w.setRules({ excludeFrontmatterRules: ["tags"] });
        await w.drainParallel();
        expect(w.indexed()).not.toContain("B.md");
        w.setRules({ excludeFrontmatterRules: ["tags: noindex"] });
        await w.drain();
        expect(w.indexed()).toContain("B.md");
        expect(w.indexed()).not.toContain("C.md");
    });

    test.each([
        ["excludeFolderPatterns", ["**", "**/Priv", "**/Private/*"]],
        ["excludeFrontmatterRules", ["tags", "tags: no", "tags: noindex"]],
    ])("a pause on the way to the rule does not take the note it is for: %s", async (key, typed) => {
        const w = await indexingWorld();
        const path = "Private/P.md";
        w.files.set(path, { file: makeFile(path, 2), content: "private text" });
        w.frontmatter.set(path, { tags: ["noindex"] });
        w.queue.enqueue([{ path, reason: "new", mtime: 2 }]);
        const seen = new Set<string>();
        for (const rule of typed) {
            w.setRules({ [key]: [rule] });
            await vi.advanceTimersByTimeAsync(5000);
            await w.drainParallel();
            w.indexed().forEach((each) => seen.add(each));
        }
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(seen).not.toContain(path);
        expect(w.indexed()).toEqual(["A.md", "B.md", "C.md", "cats/D.md"]);
    });

    test("queues each note once, and nothing when no rule was typed", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: ["**/cats/*"] });
        w.queue.enqueue([{ path: "B.md", reason: "new", mtime: 2 }]);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path).sort()).toEqual(["B.md", "C.md"]);
        w.queue.holdExcluded("B.md");
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("a note made or moved while the rule was half typed is indexed too", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        const made = makeFile("E.md", 3);
        w.files.set("E.md", { file: made, content: "new text" });
        w.events.get("create")!(made);
        w.files.delete("A.md");
        w.file.path = "F.md";
        w.files.set("F.md", { file: w.file, content: w.body });
        w.events.get("rename")!(w.file, "A.md");
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: [] });
        await w.drain();
        expect(w.indexed()).toEqual(["B.md", "C.md", "E.md", "F.md", "cats/D.md"]);
    });

    test.each(["Apply rules", "Reindex"])("a rule that %s put in force is undone by Apply rules only", async (how) => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["cats/"] });
        await w.drainParallel();
        if (how === "Reindex") {
            w.queue.settleTypedRules(); // the plugin's reindexNotes does
            await w.queue.enqueueAllNotes();
        }
        else await w.queue.applyExclusionPatterns();
        await w.drain();
        const cat = w.files.get("cats/D.md")!.file;
        w.events.get("modify")!(cat);
        w.setRules({ excludeFolderPatterns: [] });
        await w.drain();
        expect(w.indexed()).not.toContain("cats/D.md");
        await w.queue.applyExclusionPatterns();
        await w.drain();
        expect(w.indexed()).toContain("cats/D.md");
    });

    test("a rule in force since the start is undone by Apply rules only", async () => {
        vi.useFakeTimers();
        const w = await makeWorld({ excludeFolderPatterns: ["cats/"] });
        const cat = makeFile("cats/D.md", 2);
        w.files.set("cats/D.md", { file: cat, content: "a cat" });
        w.events.get("modify")!(cat);
        w.setRules({ excludeFolderPatterns: [] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("a note back in the index keeps up when that rule is typed again and taken back", async () => {
        vi.useFakeTimers();
        const w = await makeWorld({ excludeFolderPatterns: ["cats/"] });
        w.setRules({ excludeFolderPatterns: [] });
        const cat = makeFile("cats/D.md", 2);
        w.files.set("cats/D.md", { file: cat, content: "a cat" });
        w.events.get("modify")!(cat);
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: ["cats/"] });
        w.files.get("cats/D.md")!.content = "a cat, edited";
        w.events.get("modify")!(cat);
        w.setRules({ excludeFolderPatterns: [] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(w.repo.rows.filter((row) => row.path === "cats/D.md").map((row) => row.content)).toContain("a cat, edited");
    });

    test("a waiting rename still clears the old name", async () => {
        vi.useFakeTimers();
        const w = await makeWorld();
        const entry = w.files.get("A.md")!;
        w.files.delete("A.md");
        w.file.path = "F.md";
        w.files.set("F.md", entry);
        w.events.get("rename")!(w.file, "A.md");
        w.setRules({ excludeFolderPatterns: ["**"] });
        w.events.get("modify")!(w.file);
        w.setRules({ excludeFolderPatterns: [] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect([...new Set(w.repo.rows.map((row) => row.path))]).toEqual(["F.md"]);
    });

    test("Reindex pressed before the pause ends still reindexes every note", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: [] });
        await w.queue.enqueueAllNotes();
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.forceReindex)).toEqual([true, true, true, true]);
    });

    test("nothing is queued after the plugin is turned off", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: [] });
        w.queue.cleanup();
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("Apply rules pressed before the pause ends queues each note once", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: ["cats/"] });
        await w.queue.applyExclusionPatterns();
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path).sort()).toEqual(["B.md", "C.md"]);
    });
});

describe("rules applied and taken back while their removals wait", () => {
    async function applied() {
        const w = await makeWorld();
        const paths = Array.from({ length: 12 }, (_, i) => `N${i}.md`);
        for (const path of paths) w.files.set(path, { file: makeFile(path, 2), content: `text of ${path}` });
        w.queue.enqueue(paths.map((path) => ({ path, reason: "new", mtime: 2 })));
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: ["**"] });
        await w.queue.applyExclusionPatterns();
        const indexed = () => new Set(w.repo.rows.map((row) => row.path)).size;
        return { ...w, indexed };
    }

    test.each([0, 1])("every note is back after Apply rules, %i removal passes later", async (passes) => {
        const w = await applied();
        for (let i = 0; i < passes; i++) await Promise.all(w.queue.pollFileChanges(5).map(w.process));
        w.setRules({ excludeFolderPatterns: [] });
        expect(w.queue.previewExclusionApplication()).toEqual({ removed: 0, added: 13 });
        await w.queue.applyExclusionPatterns();
        await w.drainParallel();
        expect(w.indexed()).toBe(13);
        expect(w.queue.previewExclusionApplication()).toEqual({ removed: 0, added: 0 });
    });

    test("removals in progress when Apply rules is pressed are made good too", async () => {
        const w = await applied();
        w.repo.removeDelayMs = 20;
        const pass = Promise.all(w.queue.pollFileChanges(5).map(w.process));
        w.setRules({ excludeFolderPatterns: [] });
        await w.queue.applyExclusionPatterns();
        expect(w.queue.previewExclusionApplication()).toEqual({ removed: 0, added: 0 });
        await pass;
        await w.drainParallel();
        expect(w.indexed()).toBe(13);
    });

    test("pressing Apply rules again adds nothing and queues each removal once", async () => {
        const w = await applied();
        expect(w.queue.previewExclusionApplication()).toEqual({ removed: 13, added: 0 });
        await w.queue.applyExclusionPatterns();
        expect(w.queue.getFileChangeCount()).toBe(13);
    });

    test("a waiting rename and a forced reindex are not dropped by Apply rules", async () => {
        const w = await makeWorld();
        w.files.set("F.md", { file: makeFile("F.md", 2), content: w.body });
        w.files.delete("A.md");
        w.queue.enqueue([
            { path: "F.md", reason: "renamed", oldPath: "A.md", mtime: 2 },
            { path: "F.md", reason: "modified", mtime: 2, forceReindex: true },
        ]);
        await w.queue.applyExclusionPatterns();
        expect(w.queue.pollFileChanges(1)).toMatchObject([{ reason: "renamed" }]);
        expect(w.queue.pollFileChanges(1)).toMatchObject([{ forceReindex: true }]);
    });
});

describe("a new note that takes the old name while the rename waits", () => {
    async function renamed() {
        vi.useFakeTimers();
        const w = await makeWorld();
        const move = (path: string) => {
            const oldPath = w.file.path;
            const entry = w.files.get(oldPath)!;
            w.files.delete(oldPath);
            w.file.path = path;
            w.files.set(path, entry);
            w.events.get("rename")!(w.file, oldPath);
        };
        move("F.md");
        const made = makeFile("A.md", 5);
        w.files.set("A.md", { file: made, content: "a new note" });
        w.events.get("create")!(made);
        const texts = () => Object.fromEntries(w.repo.rows.filter((row) => row.chunkIndex >= 0).map((row) => [row.path, row.content]));
        return { ...w, move, texts };
    }

    test.each(["edited", "edited under a typed rule", "deleted", "renamed again", "moved to an excluded folder"])("is indexed when the renamed note is %s", async (how) => {
        const w = await renamed();
        const expected: Record<string, string> = { "A.md": "a new note", "F.md": w.body };
        if (how.startsWith("edited")) {
            if (how !== "edited") w.setRules({ excludeFolderPatterns: ["**"] });
            w.events.get("modify")!(w.file);
            w.setRules({ excludeFolderPatterns: [] });
            w.queue.settleTypedRules();
        } else {
            delete expected["F.md"];
            if (how === "deleted") { w.files.delete("F.md"); w.events.get("delete")!(w.file); }
            else if (how === "renamed again") { w.move("G.md"); expected["G.md"] = w.body; }
            else { w.setRules({ excludeFolderPatterns: ["out/"] }); w.move("out/F.md"); }
        }
        await vi.advanceTimersByTimeAsync(1000);
        await w.drainParallel();
        expect(w.texts()).toEqual(expected);
        expect([...w.metadata.keys()].sort()).toEqual(Object.keys(expected).sort());
    });
});

describe("a renamed note whose first try fails", () => {
    // `created`: when the new note with the old name appears.
    async function world(created: "before the try" | "after the try", fails: "title" | "carry") {
        vi.useFakeTimers();
        const w = await makeWorld();
        const move = (path: string) => {
            const oldPath = w.file.path;
            const entry = w.files.get(oldPath)!;
            w.files.delete(oldPath);
            w.file.path = path;
            w.files.set(path, entry);
            w.events.get("rename")!(w.file, oldPath);
        };
        const create = () => {
            const made = makeFile("A.md", 5);
            w.files.set("A.md", { file: made, content: "a new note" });
            w.events.get("create")!(made);
        };
        move("F.md");
        if (created === "before the try") create();
        const { embedTexts } = w.embedding;
        const renamePath = w.repo.renamePath.bind(w.repo);
        if (fails === "title") w.embedding.embedTexts = async () => { throw new Error("Failed to generate embedding: 429. "); };
        else w.repo.renamePath = async () => { throw new Error("write failed"); };
        await Promise.all(w.queue.pollFileChanges(5).map(w.process));
        w.embedding.embedTexts = embedTexts;
        w.repo.renamePath = renamePath;
        if (created === "after the try") create();
        const texts = () => Object.fromEntries(w.repo.rows.filter((row) => row.chunkIndex >= 0).map((row) => [row.path, row.content]));
        const titles = () => Object.fromEntries(w.repo.rows.filter((row) => row.chunkIndex < 0).map((row) => [row.path, row.content]));
        return { ...w, move, texts, titles };
    }

    describe.each(["title", "carry"] as const)("(the %s fails)", (fails) => {
        test.each(["before the try", "after the try"] as const)("keeps its text and leaves the new note's alone, created %s", async (created) => {
            const w = await world(created, fails);
            await w.drainParallel();
            expect(w.texts()).toEqual({ "A.md": "a new note", "F.md": w.body });
            expect(w.titles()).toEqual({ "A.md": "A", "F.md": "F" });
            expect(w.repo.rows).toHaveLength(4);
            expect(new Map([...w.metadata].map(([path, { mtime }]) => [path, mtime]))).toEqual(new Map([["A.md", 5], ["F.md", 2]]));
        });

        test.each(["edited", "renamed again", "deleted"])("the new note stays when the renamed one is %s before the retry", async (how) => {
            const w = await world("before the try", fails);
            // Everything ahead of the retry is done: the new note is indexed.
            while (!w.metadata.has("A.md") || w.metadata.get("A.md")!.mtime !== 5) {
                await Promise.all(w.queue.pollFileChanges(1).map(w.process));
            }
            const expected: Record<string, string> = { "A.md": "a new note", "F.md": w.body };
            if (how === "edited") w.events.get("modify")!(w.file);
            else delete expected["F.md"];
            if (how === "renamed again") { w.move("G.md"); expected["G.md"] = w.body; }
            if (how === "deleted") { w.files.delete("F.md"); w.events.get("delete")!(w.file); }
            await vi.advanceTimersByTimeAsync(1000);
            await w.drainParallel();
            expect(w.texts()).toEqual(expected);
            expect([...w.metadata.keys()].sort()).toEqual(Object.keys(expected).sort());
        });
    });
});

describe("a renamed note whose title was refused, and a new note with the old name and the same text", () => {
    // Both notes come from one template; `edited`: the new note got its text by an edit.
    test.each([true, false])("both are indexed (edited: %s)", async (edited) => {
        vi.useFakeTimers();
        const w = await makeWorld();
        const entry = w.files.get("A.md")!;
        w.files.delete("A.md");
        w.file.path = "F.md";
        w.files.set("F.md", entry);
        w.events.get("rename")!(w.file, "A.md");
        const { embedTexts } = w.embedding;
        w.embedding.embedTexts = async () => { throw new Error("Failed to generate embedding: 429. "); };
        await Promise.all(w.queue.pollFileChanges(5).map(w.process));
        w.embedding.embedTexts = embedTexts;
        const made = makeFile("A.md", 5);
        w.files.set("A.md", { file: made, content: w.body });
        w.events.get("create")!(made);
        if (edited) w.events.get("modify")!(made);
        await vi.advanceTimersByTimeAsync(1000);
        await w.drainParallel();
        const bodies = w.repo.rows.filter((row) => row.chunkIndex >= 0);
        expect(bodies.map((row) => [row.path, row.content]).sort()).toEqual([["A.md", w.body], ["F.md", w.body]]);
        expect(w.repo.rows).toHaveLength(4);
        expect(w.metadata.get("A.md")).toMatchObject({ mtime: 5 });
    });

    test("a rename that keeps failing gives up after three tries", async () => {
        const w = await makeWorld();
        w.queue.enqueue([{ path: "F.md", reason: "renamed", oldPath: "A.md", mtime: 2, attempts: 1 }]);
        const [change] = w.queue.pollFileChanges(1);
        w.queue.requeue({ ...change, attempts: 2 });
        expect(w.queue.pollFileChanges(5).map(({ path, reason, attempts }) => ({ path, reason, attempts }))).toEqual([
            { path: "A.md", reason: "deleted", attempts: undefined },
            { path: "F.md", reason: "new", attempts: 2 },
        ]);
    });
});

describe("a model load that ends while a rule is typed", () => {
    // A load that found no index of its model: main.ts clears the note
    // metadata and queues every note.
    async function loadEnds(half: Parameters<Awaited<ReturnType<typeof makeWorld>>["setRules"]>[0], opts: Parameters<typeof makeWorld>[0] = {}, sent: string[] = []) {
        vi.useFakeTimers();
        const w = await makeWorld(opts);
        const { embedTexts } = w.embedding;
        w.embedding.embedTexts = (texts) => { sent.push(...texts); return embedTexts(texts); };
        for (const path of ["B.md", "drafts/X.md"]) w.files.set(path, { file: makeFile(path, 2), content: `draft line\ntext of ${path}` });
        w.frontmatter.set("B.md", { tags: ["animal"] });
        w.frontmatter.set("drafts/X.md", { tags: ["noindex"] });
        w.queue.pollFileChanges(10);
        w.setRules(half);
        w.metadata.clear();
        w.repo.rows = [];
        await w.queue.enqueueAllNotes();
        await w.drainParallel();
        const indexed = () => [...new Set(w.repo.rows.map((row) => row.path))].sort();
        const finish = async (rules: typeof half) => {
            w.setRules(rules);
            w.queue.settleTypedRules();
            await w.drainParallel();
        };
        return { ...w, indexed, finish };
    }

    test.each([
        ["a path pattern", { excludeFolderPatterns: ["**"] }, { excludeFolderPatterns: ["**/drafts/*"] }],
        ["a frontmatter rule", { excludeFrontmatterRules: ["tags"] }, { excludeFrontmatterRules: ["tags: noindex"] }],
    ])("%s: every note the finished rule lets in is indexed, and the rule counts as typed", async (_name, half, finished) => {
        const w = await loadEnds(half);
        expect(w.indexed()).not.toContain("B.md");
        await w.finish(finished);
        expect(w.indexed()).toEqual(["A.md", "B.md"]);
        expect(w.queue.previewExclusionApplication()).toEqual({ removed: 0, added: 0 });
        // Never applied, so taking it back needs no Apply rules either.
        await w.finish({ excludeFolderPatterns: [], excludeFrontmatterRules: [] });
        expect(w.indexed()).toEqual(["A.md", "B.md", "drafts/X.md"]);
    });

    test("a content pattern: every note gets the text the finished pattern leaves", async () => {
        const w = await loadEnds({ excludeRegexPatterns: ["."] });
        expect(w.metadata.get("B.md")).toMatchObject({ mtime: 0 });
        await w.finish({ excludeRegexPatterns: [".*draft.*"] });
        const text = w.repo.rows.filter((row) => row.path === "B.md" && row.chunkIndex >= 0).map((row) => row.content).join("|");
        expect(text).toContain("text of B.md");
        expect(text).not.toContain("draft line");
        expect(w.metadata.get("B.md")).toMatchObject({ mtime: 2 });
    });

    // The pattern in force hides "draft line". A line it hides must not leave
    // the device before the user is done changing it.
    test.each([
        ["cut short", [".*dra"]],
        ["emptied, or not valid yet", []],
        ["behind another one", ["zz", ".*draft.*"]],
    ])("a content pattern in force that is being changed (%s) still hides its lines", async (_name, half) => {
        vi.useFakeTimers();
        const sent: string[] = [];
        const w = await loadEnds({ excludeRegexPatterns: half }, { excludeRegexPatterns: [".*draft.*"] }, sent);
        expect(sent.join("|")).toContain("text of B.md");
        expect(sent.join("|")).not.toMatch(/ft line/);
        // Left out on purpose now: the line is indexed.
        await w.finish({ excludeRegexPatterns: [] });
        expect(sent.join("|")).toContain("draft line\ntext of B.md");
        expect(w.metadata.get("B.md")).toMatchObject({ mtime: 2 });
    });

    test("a pattern left in the field without Reindex hides its lines while it is changed again", async () => {
        const w = await makeWorld();
        w.setRules({ excludeRegexPatterns: ["secret"] });
        expect(w.queue.contentPatterns()).toEqual([["secret"]]);
        w.queue.settleTypedRules();
        w.setRules({ excludeRegexPatterns: ["sec"] });
        expect(w.queue.contentPatterns()).toEqual([["secret"], ["sec"]]);
        w.setRules({ excludeRegexPatterns: ["secret", "x"] });
        expect(w.queue.contentPatterns()).toEqual([["secret", "x"]]);
        w.setRules({ excludeRegexPatterns: ["sec"] });
        w.queue.settleTypedRules();
        expect(w.queue.contentPatterns()).toEqual([["sec"]]);
    });

    test("going back to the pattern of the last Reindex gives back what the one in between hid", async () => {
        const w = await makeWorld({ excludeRegexPatterns: ["zz"] });
        w.setRules({ excludeRegexPatterns: ["original"] });
        w.queue.settleTypedRules();
        w.setRules({ excludeRegexPatterns: ["zz"] });
        w.queue.enqueue([{ path: "A.md", reason: "modified", mtime: 2 }]);
        await w.drainParallel();
        const text = () => w.repo.rows.find((row) => row.chunkIndex === 0)?.content;
        expect(text()).not.toBe(w.body);
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(text()).toBe(w.body);
    });

    test("a note the half-typed rule left out is not sent further on in the typing", async () => {
        const w = await loadEnds({ excludeFrontmatterRules: ["tags"] });
        w.metadata.clear();
        w.repo.rows = [];
        await w.queue.enqueueAllNotes();
        w.setRules({ excludeFrontmatterRules: ["tags: no"] });
        await w.drainParallel();
        expect(w.indexed()).toEqual(["A.md"]);
        await w.finish({ excludeFrontmatterRules: ["tags: noindex"] });
        expect(w.indexed()).toEqual(["A.md", "B.md"]);
    });

    test("an applied rule being changed still keeps its notes out", async () => {
        const w = await loadEnds({ excludeFrontmatterRules: ["tags: no"] }, { excludeFolderPatterns: ["drafts/"] });
        w.setRules({ excludeFolderPatterns: ["d"] });
        await w.queue.enqueueAllNotes();
        await w.drainParallel();
        expect(w.indexed()).toEqual(["A.md", "B.md"]);
        await w.finish({ excludeFolderPatterns: [] });
        expect(w.indexed()).toEqual(["A.md", "B.md"]);
        await w.queue.applyExclusionPatterns();
        await w.drainParallel();
        expect(w.indexed()).toEqual(["A.md", "B.md", "drafts/X.md"]);
    });
});

describe("Apply rules while a note waits", () => {
    test.each([
        ["renamed", { path: "F.md", reason: "renamed", oldPath: "A.md", mtime: 2 }],
        ["reindexed", { path: "F.md", reason: "modified", mtime: 2, forceReindex: true }],
    ] as const)("a note to be %s is queued once, so a half-typed rule sends nothing", async (_name, change) => {
        const w = await makeWorld();
        w.files.set("F.md", { file: makeFile("F.md", 2), content: w.body });
        w.files.delete("A.md");
        w.frontmatter.set("F.md", { tags: ["noindex"] });
        const sent: string[] = [];
        const { embedTexts } = w.embedding;
        w.embedding.embedTexts = async (texts: string[]) => { sent.push(...texts); return embedTexts(texts); };
        w.queue.enqueue([change]);
        await w.queue.applyExclusionPatterns();
        w.setRules({ excludeFrontmatterRules: ["tags"] });
        await Promise.all(w.queue.pollFileChanges(1).map(w.process));
        w.setRules({ excludeFrontmatterRules: ["tags: no"] });
        await w.drainParallel();
        w.setRules({ excludeFrontmatterRules: ["tags: noindex"] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(sent).toEqual([]);
        expect(w.repo.rows).toEqual([]);
    });
});

describe("OramaWorker.removeByPath", () => {
    const row = (path: string, chunkIndex: number, v: number): NoteChunkDTO => ({
        path, title: path.replace(/\.md$/, ""), content: `${path} ${chunkIndex}`,
        chunkIndex, totalChunks: 150, embedding: [1, v],
    });

    test("re-indexing a note with more than 100 chunks leaves no stale in-memory rows", async () => {
        const db = new OramaWorker();
        await db.init(2, `review-limit-${Math.random()}`, false);
        const old = Array.from({ length: 150 }, (_, i) => row("long.md", i, i / 1000));
        await db.putMulti(old);
        expect(await db.count()).toBe(150);
        // processUpdatedNote: removeByPath then putMulti of the new chunks.
        await db.removeByPath("long.md");
        await db.putMulti(Array.from({ length: 150 }, (_, i) => row("long.md", i, i / 1000)));
        expect(await db.count()).toBe(150);
    });

    test("deleting a note with more than 100 chunks removes it from search", async () => {
        const db = new OramaWorker();
        await db.init(2, `review-limit-del-${Math.random()}`, false);
        await db.putMulti(Array.from({ length: 150 }, (_, i) => row("long.md", i, i / 1000)));
        await db.removeByPath("long.md");
        const hits = await db.findSimilarChunks([1, 0], 10, 0, []);
        expect(hits.length).toBe(0);
    });
});

describe("a content pattern typed while notes are being indexed", () => {
    const PATHS = ["B.md", "C.md", "cats/D.md"];
    async function indexingWorld(excludeRegexPatterns: string[] = []) {
        vi.useFakeTimers();
        const w = await makeWorld({ excludeRegexPatterns });
        for (const path of PATHS) w.files.set(path, { file: makeFile(path, 2), content: `text of ${path}\nsecret` });
        w.queue.enqueue(PATHS.map((path) => ({ path, reason: "new", mtime: 2 })));
        const drain = async () => {
            await vi.advanceTimersByTimeAsync(1000);
            w.queue.settleTypedRules();
            await w.drainParallel();
        };
        const indexed = () => [...new Set(w.repo.rows.map((row) => row.path))].sort();
        const text = (path: string) => w.repo.rows.filter((row) => row.path === path).map((row) => row.content).join("|");
        return { ...w, drain, indexed, text };
    }

    test("takes out only what the finished pattern matches", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        expect(w.text("B.md")).not.toContain("text of");
        w.setRules({ excludeRegexPatterns: [".*secret.*"] });
        await w.drain();
        expect(w.indexed()).toEqual(["A.md", "B.md", "C.md", "cats/D.md"]);
        expect(w.text("B.md")).toContain("text of B.md");
        expect(w.text("B.md")).not.toContain("secret");
    });

    test("a pattern being widened hides what the finished one will, before the field is left", async () => {
        const w = await indexingWorld(["text of"]);
        w.setRules({ excludeRegexPatterns: ["text of.*"] });
        await w.drainParallel();
        expect(w.text("B.md")).not.toContain("B.md");
        expect(w.text("B.md")).toContain("secret");
    });

    test("a pause in the middle of the pattern does not settle it", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drain();
        await w.drain();
        w.setRules({ excludeRegexPatterns: [] });
        await w.drain();
        expect(w.text("C.md")).toContain("text of C.md\nsecret");
    });

    test("waits until the typing is over, and leaves notes taken with the final pattern", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: [".*"] });
        await vi.advanceTimersByTimeAsync(5000);
        w.setRules({ excludeRegexPatterns: ["secret"] });
        w.queue.enqueue([{ path: "B.md", reason: "modified", mtime: 2 }]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(w.queue.pollFileChanges(10).map((change) => change.path)).toEqual(["B.md"]);
        w.queue.enqueue([{ path: "B.md", reason: "modified", mtime: 2 }]);
        await w.drainParallel();
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path).sort()).toEqual(["C.md", "cats/D.md"]);
    });

    test("Apply rules ends the typing of a content pattern too", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: [] });
        await w.queue.applyExclusionPatterns();
        await w.drainParallel();
        expect(w.text("B.md")).toContain("text of B.md");
    });

    test("only text that is not final is stored without its mtime", async () => {
        const w = await indexingWorld();
        const mtimes = () => PATHS.map((path) => w.metadata.get(path)?.mtime);
        w.setRules({ excludeFolderPatterns: ["other/"] });
        await w.drainParallel();
        expect(mtimes()).toEqual([2, 2, 2]);
        w.setRules({ excludeRegexPatterns: ["sec"] });
        w.queue.enqueue(PATHS.map((path) => ({ path, reason: "modified", mtime: 2 })));
        await w.drainParallel();
        expect(mtimes()).toEqual([0, 0, 0]);
        w.setRules({ excludeRegexPatterns: ["secret"] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(mtimes()).toEqual([2, 2, 2]);
    });

    test("a note emptied by a half-typed pattern is read again after a restart", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: ["secret"] });
        await w.quit();
        expect(w.text("B.md")).toContain("text of B.md");
        w.queue.cleanup();
        await w.queue.initialize();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("notes indexed before the typing wait for Reindex, as the setting says", async () => {
        const w = await indexingWorld(["old"]);
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: ["secret"] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("a note the rules exclude by then stays out", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: [], excludeFolderPatterns: ["cats/"] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path).sort()).toEqual(["B.md", "C.md"]);
        w.setRules({ excludeFolderPatterns: [] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path)).toEqual(["cats/D.md"]);
    });

    test("a note also dropped by a typed rule is queued once, a deleted one not at all", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeFolderPatterns: ["**"] });
        w.events.get("modify")!(w.files.get("B.md")!.file);
        w.files.delete("C.md");
        w.setRules({ excludeRegexPatterns: [], excludeFolderPatterns: [] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.path).sort()).toEqual(["B.md", "cats/D.md"]);
    });

    test("a note taken again after the pattern was taken back is left alone", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: [] });
        w.queue.enqueue(PATHS.map((path) => ({ path, reason: "modified", mtime: 2 })));
        await w.drainParallel();
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });

    test("Reindex pressed before the pause ends still reindexes every note", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: [] });
        await w.queue.enqueueAllNotes();
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.pollFileChanges(10).map((change) => change.forceReindex)).toEqual([true, true, true, true]);
    });

    test("Reindex settles the pattern in force", async () => {
        const w = await indexingWorld();
        w.setRules({ excludeRegexPatterns: ["secret"] });
        await w.drainParallel();
        w.queue.settleTypedRules(); // the plugin's reindexNotes does
        await w.queue.enqueueAllNotes();
        await w.drainParallel();
        w.setRules({ excludeRegexPatterns: ["secret", "x"] });
        await vi.advanceTimersByTimeAsync(1000);
        w.queue.settleTypedRules();
        expect(w.queue.getFileChangeCount()).toBe(0);
    });
});

// Settings are saved at every key. What a finished rule keeps on the device
// stays there while the rule is being changed.
describe("a finished rule that is being changed", () => {
    async function world(rules: Partial<Record<"excludeFolderPatterns" | "excludeFrontmatterRules" | "excludeRegexPatterns", string[]>>) {
        vi.useFakeTimers();
        const w = await makeWorld();
        const sent: string[] = [];
        const { embedTexts } = w.embedding;
        w.embedding.embedTexts = async (texts) => { sent.push(...texts); return embedTexts(texts); };
        const file = makeFile("Private/x.md", 2);
        w.files.set(file.path, { file, content: "open words\nsecret: PIN 1234" });
        w.frontmatter.set(file.path, { tags: ["noindex"] });
        w.setRules(rules);
        w.queue.settleTypedRules();
        await w.quit();
        const edit = async () => {
            file.stat.mtime++;
            w.events.get("modify")!(file);
            await vi.advanceTimersByTimeAsync(1500);
            await w.drainParallel();
        };
        return { ...w, edit, leaked: () => sent.some((text) => text.includes("1234")) };
    }

    test("(control) without a rule the note is sent", async () => {
        const w = await world({});
        expect(w.leaked()).toBe(true);
    });

    test("(control) with the rule in force an edit and a restart send nothing", async () => {
        const w = await world({ excludeFolderPatterns: ["Private/"] });
        await w.edit();
        await w.quit();
        expect(w.leaked()).toBe(false);
    });

    test.each([
        ["a path pattern", { excludeFolderPatterns: ["Private/"] }, { excludeFolderPatterns: ["Priv"] }],
        ["a property rule", { excludeFrontmatterRules: ["tags: noindex"] }, { excludeFrontmatterRules: ["tags: noinde"] }],
        ["a content pattern", { excludeRegexPatterns: ["secret: .*"] }, { excludeRegexPatterns: ["secret"] }],
    ])("%s cut short: an edit sends nothing the rule kept", async (_name, rule, cut) => {
        const w = await world(rule);
        w.setRules(cut);
        await w.edit();
        expect(w.leaked()).toBe(false);
    });

    test("a rule left in the field but never applied is kept too", async () => {
        const w = await world({});
        w.setRules({ excludeFolderPatterns: ["Private/"] });
        w.queue.settleTypedRules();
        const before = w.repo.rows.filter((row) => row.path === "Private/x.md");
        expect(before).not.toEqual([]);
        w.files.get("Private/x.md")!.content = "new words 5678";
        w.setRules({ excludeFolderPatterns: ["Priv"] });
        await w.edit();
        expect(w.repo.rows.some((row) => row.content.includes("5678"))).toBe(false);
        // Taken back on purpose: the edit is indexed when the field is left.
        w.setRules({ excludeFolderPatterns: [] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(w.repo.rows.some((row) => row.content.includes("5678"))).toBe(true);
    });

    test("once the shorter rule is left in the field, it alone decides", async () => {
        const w = await world({ excludeFolderPatterns: ["Private/"] });
        w.setRules({ excludeFolderPatterns: ["Priv"] });
        w.queue.settleTypedRules();
        await w.edit();
        expect(w.leaked()).toBe(true);
    });

    // The settings tab can be used while the plugin is still starting.
    test("a startup sync in the middle of the typing takes nothing out and sends nothing", async () => {
        const w = await world({ excludeFolderPatterns: ["Private/"] });
        const made = makeFile("New.md", 3);
        w.files.set("New.md", { file: made, content: "a new note" });
        w.queue.cleanup();
        w.setRules({ excludeFolderPatterns: ["Pri*", "**"] });
        await w.queue.initialize();
        expect(w.queue.pollFileChanges(10)).toEqual([]);
        w.setRules({ excludeFolderPatterns: ["Priv"] });
        await w.edit();
        expect(w.leaked()).toBe(false);
        w.setRules({ excludeFolderPatterns: ["Private/"] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect([...new Set(w.repo.rows.map((row) => row.path))].sort()).toEqual(["A.md", "New.md"]);
    });

    test("a note taken after such a startup, with a half-typed content pattern, is taken again", async () => {
        const w = await world({});
        w.queue.cleanup();
        w.setRules({ excludeRegexPatterns: ["."] });
        await w.queue.initialize();
        await w.edit();
        const text = () => w.repo.rows.filter((row) => row.path === "Private/x.md").map((row) => row.content).join("|");
        expect(text()).not.toContain("open words");
        w.setRules({ excludeRegexPatterns: ["secret: .*"] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(text()).toContain("open words");
        expect(text()).not.toContain("1234");
    });

    // Obsidian fires one event for the folder and one for each note in it.
    test.each(["folder first", "note first"])("an excluded folder that is renamed stays out (%s)", async (order) => {
        const w = await world({ excludeFolderPatterns: ["Private/"] });
        const note = w.files.get("Private/x.md")!;
        w.files.delete("Private/x.md");
        note.file.path = "Personal/x.md";
        w.files.set("Personal/x.md", note);
        const rename = (file: { path: string }, oldPath: string) => {
            void w.settings.followRename(oldPath, file.path);
            w.events.get("rename")!(file as TFile, oldPath);
        };
        const events = [() => rename({ path: "Personal" }, "Private"), () => rename(note.file, "Private/x.md")];
        (order === "folder first" ? events : events.reverse()).forEach((fire) => fire());
        await w.drainParallel();
        await w.edit();
        expect(w.leaked()).toBe(false);
        // The rule taken away again: Apply rules brings the note in, as for any rule in force.
        w.setRules({ excludeFolderPatterns: ["Private/"] });
        w.queue.settleTypedRules();
        await w.drainParallel();
        expect(w.leaked()).toBe(false);
        await w.queue.applyExclusionPatterns();
        await w.drainParallel();
        expect(w.leaked()).toBe(true);
    });

    const rowText = (w: Awaited<ReturnType<typeof world>>) =>
        w.repo.rows.filter((row) => row.path === "Private/x.md").map((row) => row.content).join("|");

    test("a rule added on another device: an edit sends nothing it keeps, and once it is taken back there the note is read again", async () => {
        const w = await world({ excludeFolderPatterns: ["Private/"] });
        expect(w.leaked()).toBe(false);
        await w.elsewhere({ excludeFolderPatterns: [] });
        await w.elsewhere({ excludeFolderPatterns: ["Private/"] });
        await w.edit();
        expect(w.leaked()).toBe(false);
    });

    test("a note edited under a rule from another device is indexed when that rule goes away", async () => {
        const w = await world({});
        w.files.get("Private/x.md")!.content = "new words 5678";
        await w.elsewhere({ excludeFolderPatterns: ["Private/"] });
        await w.edit();
        expect(rowText(w)).not.toContain("5678");
        await w.elsewhere({ excludeFolderPatterns: [] });
        await w.drainParallel();
        expect(rowText(w)).toContain("5678");
    });
});
