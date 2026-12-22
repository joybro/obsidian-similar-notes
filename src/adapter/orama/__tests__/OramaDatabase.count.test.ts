import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import type { NoteChunkDTO } from "@/domain/model/NoteChunkDTO";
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
