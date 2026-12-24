import "fake-indexeddb/auto";
import { EMPTY } from "rxjs";
import { expect, test, vi } from "vitest";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import { NoteIndexingService } from "@/application/NoteIndexingService";
import { NoteChunk } from "@/domain/model/NoteChunk";
import { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { NoteChangeQueue, type NoteChange } from "@/infrastructure/noteChangeQueue";

vi.mock("@/utils/errorHandling", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/errorHandling")>()),
    showNoteErrorNotice: vi.fn(),
}));

const MTIME = 1000;
const settings = {
    excludeFolderPatterns: [],
    excludeFrontmatterRules: [],
    indexingDelaySeconds: 0,
    includeFrontmatter: false,
    excludeRegexPatterns: [],
};
const file = { path: "a.md", extension: "md", basename: "a", stat: { mtime: MTIME } };
const vault = {
    getMarkdownFiles: () => [file],
    getFileByPath: (p: string) => (p === "a.md" ? file : null),
    on: () => ({}),
    offref: () => {},
};
const metadataCache = { getFileCache: () => null };
const settingsService = { getNewSettingsObservable: () => EMPTY, get: () => settings };

function repoOf(db: OramaWorker) {
    return {
        removeByPath: (p: string) => db.removeByPath(p),
        putMulti: (chunks: NoteChunk[]) => db.putMulti(chunks.map((c) => c.toDTO())),
        replaceByPath: (p: string, chunks: NoteChunk[]) =>
            db.replaceByPath(p, chunks.map((c) => c.toDTO())),
        renamePath: (a: string, b: string) => db.renamePath(a, b),
        getByPath: async (p: string) =>
            (await db.getByPath(p)).map(
                (d) => new NoteChunk(d.path, d.title, d.content, d.chunkIndex, d.totalChunks, d.embedding)
            ),
        getPathsWithoutTitleChunk: () => db.getPathsWithoutTitleChunk(),
    };
}

async function startQueue(vaultId: string) {
    const mtimes = new IndexedNoteMTimeStore();
    await mtimes.init(vaultId);
    const errored = new ErroredNoteStore();
    await errored.init(vaultId);
    const queue = new NoteChangeQueue(
        vault as never,
        metadataCache as never,
        mtimes,
        settingsService as never,
        errored
    );
    await queue.initialize();
    return { mtimes, errored, queue };
}

// A vault indexed before title rows existed gets them by the startup backfill
// (title-vector spec "Backfill"). Backfilling one note removes its rows and
// writes them back with a title row in a second, separate write. If that
// second write does not land (Obsidian quit mid-backfill, an IndexedDB write
// error), the note must not stay out of the index across restarts.
test("a title backfill interrupted after removing the note's rows: the note is indexed again on the next start", async () => {
    const vaultId = `backfill-interrupt-${Math.random()}`;

    // Old version: a.md indexed with one body row and no title row; its mtime recorded.
    const seed = new OramaWorker();
    await seed.init(2, vaultId, false);
    await seed.putMulti([
        { path: "a.md", title: "a", content: "alpha body", chunkIndex: 0, totalChunks: 1, embedding: [1, 0] },
    ]);
    const first = await startQueue(vaultId);
    await first.mtimes.setMetadata("a.md", MTIME, "v1:x");
    first.mtimes.close();
    first.errored.close();

    // Start after upgrade: load the index, queue the backfill.
    const db = new OramaWorker();
    expect(await db.init(2, vaultId, true)).toBe(true);
    const run1 = await startQueue(vaultId);
    expect(run1.queue.getFileChangeCount()).toBe(0);
    const repo = repoOf(db);
    let failPut = true;
    const service = new NoteIndexingService(
        {} as never,
        {
            ...repo,
            putMulti: async (chunks: NoteChunk[]) => {
                if (failPut) throw new Error("write did not land");
                return repo.putMulti(chunks);
            },
            // The atomic replace fails as a whole (transaction aborted).
            replaceByPath: async (path: string, chunks: NoteChunk[]) => {
                if (failPut) throw new Error("write did not land");
                return repo.replaceByPath(path, chunks);
            },
        } as never,
        run1.queue,
        {} as never,
        {
            embedTexts: async (texts: string[]) => texts.map(() => [0, 1]),
            supportsParallelProcessing: () => false,
        } as never,
        { refreshActiveNote: () => {} } as never,
        settingsService as never,
        { vault, metadataCache, workspace: { getActiveFile: () => null } } as never,
        run1.errored
    );
    await service.enqueueTitleBackfill();
    const backfill = run1.queue.pollFileChanges(10);
    expect(backfill.map((c) => c.reason)).toEqual(["title-backfill"]);
    await (service as unknown as { processChange(c: NoteChange): Promise<void> }).processChange(backfill[0]);
    failPut = false;
    run1.queue.cleanup();
    run1.mtimes.close();
    run1.errored.close();

    // Next start: same vault, a.md unchanged on disk.
    const db2 = new OramaWorker();
    await db2.init(2, vaultId, true);
    const run2 = await startQueue(vaultId);
    const rows = await db2.getByPath("a.md");
    const queued = run2.queue.pollFileChanges(10).map((c: NoteChange) => c.path);
    const titleBackfill = db2.getPathsWithoutTitleChunk();

    // Either its rows survived, or it is queued to be indexed again.
    expect({ rows: rows.length, queued, titleBackfill }).not.toEqual({
        rows: 0,
        queued: [],
        titleBackfill: [],
    });
    // The status still counts it as indexed.
    expect(run2.mtimes.getAllPaths()).toEqual(["a.md"]);
});

// A vault indexed before title rows existed gets them by the startup backfill
// (title-vector spec "Backfill"). Backfilling one note removes its rows and
// writes them back with a title row in a second, separate write. If that
// second write does not land (Obsidian quit mid-backfill, an IndexedDB write
// error), the note must not stay out of the index across restarts.
test("a title backfill whose write fails once: the in-session retry leaves the note indexed or errored", async () => {
    const vaultId = `backfill-interrupt-${Math.random()}`;

    // Old version: a.md indexed with one body row and no title row; its mtime recorded.
    const seed = new OramaWorker();
    await seed.init(2, vaultId, false);
    await seed.putMulti([
        { path: "a.md", title: "a", content: "alpha body", chunkIndex: 0, totalChunks: 1, embedding: [1, 0] },
    ]);
    const first = await startQueue(vaultId);
    await first.mtimes.setMetadata("a.md", MTIME, "v1:x");
    first.mtimes.close();
    first.errored.close();

    // Start after upgrade: load the index, queue the backfill.
    const db = new OramaWorker();
    expect(await db.init(2, vaultId, true)).toBe(true);
    const run1 = await startQueue(vaultId);
    expect(run1.queue.getFileChangeCount()).toBe(0);
    const repo = repoOf(db);
    let failPut = true;
    const service = new NoteIndexingService(
        {} as never,
        {
            ...repo,
            putMulti: async (chunks: NoteChunk[]) => {
                if (failPut) throw new Error("write did not land");
                return repo.putMulti(chunks);
            },
            // The atomic replace fails as a whole (transaction aborted).
            replaceByPath: async (path: string, chunks: NoteChunk[]) => {
                if (failPut) throw new Error("write did not land");
                return repo.replaceByPath(path, chunks);
            },
        } as never,
        run1.queue,
        {} as never,
        {
            embedTexts: async (texts: string[]) => texts.map(() => [0, 1]),
            supportsParallelProcessing: () => false,
        } as never,
        { refreshActiveNote: () => {} } as never,
        settingsService as never,
        { vault, metadataCache, workspace: { getActiveFile: () => null } } as never,
        run1.errored
    );
    await service.enqueueTitleBackfill();
    const backfill = run1.queue.pollFileChanges(10);
    expect(backfill.map((c) => c.reason)).toEqual(["title-backfill"]);
    await (service as unknown as { processChange(c: NoteChange): Promise<void> }).processChange(backfill[0]);
    failPut = false;
    // The failure was re-queued for an in-session retry; run it.
    const retry = run1.queue.pollFileChanges(10);
    expect(retry.map((c) => c.reason)).toEqual(["title-backfill"]);
    await (service as unknown as { processChange(c: NoteChange): Promise<void> }).processChange(retry[0]);
    const rows = await db.getByPath("a.md");
    expect({ rows: rows.length, errored: run1.errored.getAllPaths() }).not.toEqual({ rows: 0, errored: [] });
});
