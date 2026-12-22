import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import type { NoteChunkDTO } from "@/domain/model/NoteChunkDTO";
import { IndexedDBChunkStorage } from "@/infrastructure/IndexedDBChunkStorage";
import { OramaWorker } from "../OramaDatabase";

const note = (path: string, bodyChunks: number): NoteChunkDTO[] =>
    [...Array(bodyChunks).keys(), -1].map((chunkIndex) => ({
        path,
        title: path,
        content: `${path} ${chunkIndex}`,
        chunkIndex,
        totalChunks: bodyChunks,
        embedding: [1, 0],
    }));

// title-vector spec "Query paths": count() returns body chunks only.
test("the chunk count leaves out title rows after a long note is shortened", async () => {
    const db = new OramaWorker();
    const vaultId = "count-after-shortening";
    await db.init(2, vaultId, false);
    await db.replaceByPath("a.md", note("a.md", 5));
    await db.replaceByPath("b.md", note("b.md", 3));
    await db.replaceByPath("a.md", note("a.md", 8));
    expect(await db.count()).toBe(11);

    await db.replaceByPath("a.md", note("a.md", 3));
    expect(await db.count()).toBe(6);

    await db.renamePath("a.md", "c.md");
    expect(await db.count()).toBe(6);
    await db.removeByPath("b.md");
    expect(await db.count()).toBe(3);

    const reloaded = new OramaWorker();
    await reloaded.init(2, vaultId, true);
    expect(await reloaded.count()).toBe(3);
});

// "Reindex all notes" opens the same worker again with an empty index.
test("the chunk count starts over when the same worker is opened empty again", async () => {
    const db = new OramaWorker();
    const vaultId = "count-after-reindex";
    await db.init(2, vaultId, false);
    await db.replaceByPath("a.md", note("a.md", 5));
    await db.replaceByPath("b.md", note("b.md", 3));
    expect(await db.count()).toBe(8);

    await db.init(2, vaultId, false);
    expect(await db.count()).toBe(0);
    await db.replaceByPath("a.md", note("a.md", 5));
    expect(await db.count()).toBe(5);
});

// Rows load in batches of 100, so title rows of the first batch are already
// counted when a later batch shows that the stored index must be discarded.
test("the chunk count starts over when a later batch has vectors of another size", async () => {
    const vaultId = "count-after-discard";
    const storage = new IndexedDBChunkStorage();
    await storage.init(vaultId);
    const stored = (chunk: NoteChunkDTO) => ({
        ...chunk,
        pathHash: chunk.path,
        lastUpdated: 0,
    });
    await storage.putMulti(note("a.md", 99).map(stored));
    await storage.putMulti(
        note("b.md", 1).map((c) => stored({ ...c, embedding: [1, 0, 0] }))
    );

    const db = new OramaWorker();
    expect(await db.init(2, vaultId, true)).toBe(false);
    expect(await db.count()).toBe(0);
    await db.replaceByPath("a.md", note("a.md", 5));
    expect(await db.count()).toBe(5);
});
