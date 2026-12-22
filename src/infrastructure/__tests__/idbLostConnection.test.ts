import "fake-indexeddb/auto";
import { forceCloseDatabase } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import { IndexedDBChunkStorage } from "../IndexedDBChunkStorage";
import { IndexedDBErroredStorage } from "../IndexedDBErroredStorage";
import { IndexedDBMTimeStorage } from "../IndexedDBMTimeStorage";

// The browser may close a connection on its own (storage trouble, an app put
// in the background on a phone). It fires "close" on the connection, and every
// later transaction on it throws, so without a new connection no note can be
// saved until Obsidian restarts.

const opened: IDBDatabase[] = [];
beforeEach(() => {
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
        const request = open(name, version);
        request.addEventListener("success", () => opened.push(request.result));
        return request;
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    opened.length = 0;
});

const loseConnections = () => {
    for (const db of opened.splice(0)) {
        forceCloseDatabase(db as unknown as Parameters<typeof forceCloseDatabase>[0]);
    }
};

const deleteDatabase = (name: string) =>
    new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error("delete failed"));
    });

const chunk = (path: string) => ({
    path, pathHash: path, title: path, content: path,
    chunkIndex: 0, totalChunks: 1, embedding: [1, 0], lastUpdated: 0,
});
const errored = (path: string) => ({ path, error: "x", attempts: 3, lastTriedAt: 0 });

interface Subject {
    init(vaultId: string): Promise<void>;
    write(path: string): Promise<void>;
    paths(): Promise<string[]>;
    close(): void | Promise<void>;
}

const chunks = (): Subject => {
    const s = new IndexedDBChunkStorage();
    return {
        init: (id) => s.init(id),
        write: (path) => s.replaceByPath(path, [chunk(path)]),
        paths: async () => {
            const found: string[] = [];
            await s.loadInBatches(100, async (batch) => {
                found.push(...batch.map((c) => c.path));
            });
            return found.sort();
        },
        close: () => s.close(),
    };
};
const mtimes = (): Subject => {
    const s = new IndexedDBMTimeStorage();
    return {
        init: (id) => s.init(id),
        write: (path) => s.set(path, 1),
        paths: async () => Object.keys(await s.getAll()).sort(),
        close: () => s.close(),
    };
};
const erroredNotes = (): Subject => {
    const s = new IndexedDBErroredStorage();
    return {
        init: (id) => s.init(id),
        write: (path) => s.set(errored(path)),
        paths: async () => Object.keys(await s.getAll()).sort(),
        close: () => s.close(),
    };
};

let sequence = 0;

describe.each([
    ["chunks", "similar-notes", chunks],
    ["mtimes", "similar-notes-mtimes", mtimes],
    ["errored notes", "similar-notes-errored", erroredNotes],
] as const)("the %s database after the browser closed the connection", (_label, suffix, create) => {
    const start = async () => {
        const vaultId = `lost-${sequence++}`;
        const storage = create();
        await storage.init(vaultId);
        await storage.write("a.md");
        return { storage, vaultId };
    };

    it("saves again and keeps what was stored", async () => {
        const { storage } = await start();
        loseConnections();
        await storage.write("b.md");
        expect(await storage.paths()).toEqual(["a.md", "b.md"]);
    });

    it("opens one new connection for writes that arrive together", async () => {
        const { storage } = await start();
        loseConnections();
        await Promise.all([storage.write("b.md"), storage.write("c.md")]);
        expect(opened).toHaveLength(1);
        expect(await storage.paths()).toEqual(["a.md", "b.md", "c.md"]);
    });

    it("recovers every time it happens", async () => {
        const { storage } = await start();
        loseConnections();
        await storage.write("b.md");
        loseConnections();
        await storage.write("c.md");
        expect(await storage.paths()).toEqual(["a.md", "b.md", "c.md"]);
    });

    it("still gives way to a deleteDatabase on the new connection", async () => {
        const { storage, vaultId } = await start();
        loseConnections();
        await storage.write("b.md");
        await deleteDatabase(`${vaultId}-${suffix}`);
        // It does not come back into the database of the next instance either.
        const next = create();
        await next.init(vaultId);
        await expect(storage.write("c.md")).rejects.toThrow();
        expect(await next.paths()).toEqual([]);
    });

    // An empty database made here would hold only the notes saved from now on,
    // while the other databases still list every note as indexed.
    it("does not create the database again when the browser removed it", async () => {
        const { storage, vaultId } = await start();
        loseConnections();
        await deleteDatabase(`${vaultId}-${suffix}`);
        await expect(storage.write("b.md")).rejects.toThrow();
        const names = (await indexedDB.databases()).map((d) => d.name);
        expect(names).not.toContain(`${vaultId}-${suffix}`);
    });

    it("stays closed once it was closed on purpose", async () => {
        const { storage } = await start();
        loseConnections();
        await storage.close();
        await expect(storage.write("b.md")).rejects.toThrow();
        expect(opened).toHaveLength(0);
    });

    it("closes a connection that opens after it was closed on purpose", async () => {
        const { storage, vaultId } = await start();
        loseConnections();
        const write = storage.write("b.md");
        const rejected = expect(write).rejects.toThrow();
        await storage.close();
        await rejected;
        const next = create();
        await next.init(vaultId);
        expect(await next.paths()).toEqual(["a.md"]);
        await next.close();
        // A connection left open would block this.
        await deleteDatabase(`${vaultId}-${suffix}`);
    });
});

it("a note edited after the connection was lost is in the index at the next start", async () => {
    const vaultId = "lost-worker";
    const rows = (path: string) => [
        { path, title: path, content: path, chunkIndex: 0, totalChunks: 1, embedding: [1, 0] },
    ];
    const db = new OramaWorker();
    await db.init(2, vaultId, false);
    await db.replaceByPath("a.md", rows("a.md"));
    loseConnections();
    await db.replaceByPath("b.md", rows("b.md"));

    const next = new OramaWorker();
    await next.init(2, vaultId, true);
    expect(await next.count()).toBe(2);
});
