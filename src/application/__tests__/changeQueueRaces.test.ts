import "fake-indexeddb/auto";
import { EMPTY } from "rxjs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TFile } from "obsidian";
import { Note } from "@/domain/model/Note";
import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteChunkDTO } from "@/domain/model/NoteChunkDTO";
import { NoteChangeQueue, type NoteChange } from "@/infrastructure/noteChangeQueue";
import { computeIndexableTextHash } from "@/utils/indexableTextHash";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import { NoteIndexingService } from "../NoteIndexingService";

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
    };
    const values = { excludeFolderPatterns: [] as string[], excludeFrontmatterRules: [], excludeRegexPatterns: [], includeFrontmatter: false, indexingDelaySeconds: 1 };
    const settings = { getNewSettingsObservable: () => EMPTY, get: () => values };
    const cache = { getFileCache: () => null };
    const queue = new NoteChangeQueue(vault as never, cache as never, store as never, settings as never, errorStore as never);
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
    const service = new NoteIndexingService(notes as never, repo as never, queue, splitter as never, embedding as never, { dropCachedLists: () => undefined } as never, settings as never, app as never, errorStore as never);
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
    return { file, files, events, metadata, repo, queue, drainParallel, errors, body };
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
