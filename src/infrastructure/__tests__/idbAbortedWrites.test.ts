import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { IndexedDBChunkStorage } from "../IndexedDBChunkStorage";
import { IndexedDBErroredStorage } from "../IndexedDBErroredStorage";

// A write is durable only once its transaction completes: the browser can
// still abort it after every request succeeded (disk full, I/O error). A write
// reported as done then lets the caller update the other database, e.g. drop a
// deleted note's mtime while its chunks are still stored (indexing-status
// spec section 6: nothing downstream may swallow a failure).

afterEach(() => vi.restoreAllMocks());

/** Aborts the transaction `write` opens, after all of its requests succeeded. */
async function abortedAtCommit<T>(write: () => Promise<T>): Promise<T> {
    const spy = vi.spyOn(IDBDatabase.prototype, "transaction");
    const result = write();
    const tx = spy.mock.results[0].value as IDBTransaction;
    const store = tx.objectStore(tx.objectStoreNames[0]);
    const abortAfter = (rounds: number) => {
        store.count().onsuccess = () =>
            rounds === 0 ? tx.abort() : abortAfter(rounds - 1);
    };
    abortAfter(10);
    return result;
}

const chunk = {
    path: "a.md", pathHash: "h", title: "a", content: "a",
    chunkIndex: 0, totalChunks: 1, embedding: [1], lastUpdated: 0,
};
const errored = { path: "a.md", error: "x", attempts: 3, lastTriedAt: 0 };

it.each<[string, (storage: IndexedDBChunkStorage) => Promise<unknown>]>([
    ["removeByPath", (storage) => storage.removeByPath("a.md")],
    ["clear", (storage) => storage.clear()],
])("chunk storage %s rejects when its transaction is aborted", async (name, write) => {
    const storage = new IndexedDBChunkStorage();
    await storage.init(`aborted-chunks-${name}`);
    await storage.putMulti([chunk]);
    await expect(abortedAtCommit(() => write(storage))).rejects.toThrow();
    expect(await storage.count()).toBe(1);
});

it.each<[string, (storage: IndexedDBErroredStorage) => Promise<unknown>]>([
    ["set", (storage) => storage.set({ ...errored, attempts: 9 })],
    ["delete", (storage) => storage.delete("a.md")],
    ["clear", (storage) => storage.clear()],
])("errored storage %s rejects when its transaction is aborted", async (name, write) => {
    const storage = new IndexedDBErroredStorage();
    await storage.init(`aborted-errored-${name}`);
    await storage.set(errored);
    await expect(abortedAtCommit(() => write(storage))).rejects.toThrow();
    expect((await storage.getAll())["a.md"].attempts).toBe(3);
});
