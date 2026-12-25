import { EMPTY } from "rxjs";
import { expect, test, vi } from "vitest";
import { ModelLoadGate } from "@/application/ModelLoadGate";

// Same base-class stand-ins as mainUnload.test.ts: main.ts only needs them
// to exist as classes here.
vi.mock("obsidian", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class Base {
        app: unknown;
        manifest: unknown;
        constructor(app?: unknown, manifest?: unknown) {
            this.app = app;
            this.manifest = manifest;
        }
    }
    return {
        ...actual,
        Plugin: Base,
        ItemView: Base,
        EditorSuggest: Base,
        SuggestModal: Base,
        FuzzySuggestModal: Base,
        Component: Base,
        MarkdownRenderer: { render: vi.fn() },
    };
});

vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/orama.worker", () => ({ default: class {} }));

import "fake-indexeddb/auto";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { NoteChangeQueue } from "@/infrastructure/noteChangeQueue";
import MainPlugin from "../main";

// Changing the model (or "Reindex all") clears the note metadata at once, but
// the stored rows only after the new model has loaded, which can be a long
// download. Obsidian closed in between leaves the old rows with no metadata:
// nothing marks them for removal, so a note deleted before the next start
// would stay in search results for good, and rows of an old model with the
// same vector size would be searched with the new model's vectors.
const SETTINGS = {
    modelProvider: "builtin",
    modelId: "m",
    excludeFolderPatterns: [],
    excludeFrontmatterRules: [],
};

async function startAfter(prepare: {
    clearMetadata: boolean;
    erroredPath?: string;
    dropChunkDatabase?: boolean;
}) {
    const vaultId = `interrupted-model-change-${Math.random()}`;
    const row = (path: string) => ({
        path, title: path, content: path, chunkIndex: 0, totalChunks: 1, embedding: [1, 0],
    });
    const seed = new OramaWorker();
    await seed.init(2, vaultId, false);
    await seed.replaceByPath("deleted.md", [row("deleted.md")]);
    await seed.replaceByPath("kept.md", [row("kept.md")]);
    const before = new IndexedNoteMTimeStore();
    await before.init(vaultId);
    await before.setMetadata("deleted.md", 1, "v1:x");
    await before.setMetadata("kept.md", 1, "v1:x");
    if (prepare.clearMetadata) await before.clear();
    before.close();
    if (prepare.dropChunkDatabase) {
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(`${vaultId}-similar-notes`);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(new Error(String(request.error)));
        });
    }

    // Next start: deleted.md is gone from the vault.
    const file = { path: "kept.md", extension: "md", stat: { mtime: 1 } };
    const vault = {
        configDir: ".obsidian",
        adapter: { exists: async () => true, mkdir: async () => {} },
        getMarkdownFiles: () => [file],
        on: () => ({}),
        offref: () => {},
    };
    const mtimes = new IndexedNoteMTimeStore();
    await mtimes.init(vaultId);
    const errored = new ErroredNoteStore();
    await errored.init(vaultId);
    if (prepare.erroredPath) {
        await errored.set(prepare.erroredPath, { error: "x", attempts: 3, mtime: 1 });
    }
    const settingsService = { getNewSettingsObservable: () => EMPTY, get: () => SETTINGS };
    const queue = new NoteChangeQueue(
        vault as never,
        { getFileCache: () => null } as never,
        mtimes,
        settingsService as never,
        errored
    );
    await queue.initialize();
    const db = new OramaWorker();
    const plugin = new MainPlugin(
        { appId: vaultId, vault } as never,
        { id: "similar-notes", version: "0.0.0" } as never
    );
    Object.assign(plugin as unknown as Record<string, unknown>, {
        modelLoadGate: new ModelLoadGate({ setWaiting: () => {} }),
        modelService: { switchProvider: async () => {}, getVectorSize: () => 2 },
        settingsService,
        noteIndexingService: {
            stopLoop: () => {},
            startLoop: () => {},
            enqueueTitleBackfill: async () => {},
        },
        noteChunkingService: { init: async () => {} },
        noteChunkRepository: {
            init: (size: number, vault: string, loadExisting: boolean) =>
                db.init(size, vault, loadExisting),
            count: () => db.count(),
        },
        noteChangeQueue: queue,
        indexedNotesMTimeStore: mtimes,
        erroredNoteStore: errored,
        ownSettingTab: { dispose: () => {}, setNoteChunkRepository: async () => {} },
    });
    const rebuild = vi.spyOn(queue, "enqueueAllNotes");
    await plugin.init("m", true, false);
    // init() does not wait for a rebuild's queueing, which awaits IndexedDB.
    await Promise.all(rebuild.mock.results.map((result) => result.value));
    return {
        found: (await db.findSimilarChunks([1, 0], 10)).map(({ chunk }) => chunk.path),
        queued: queue.pollFileChanges(10).map(({ path, reason }) => `${reason} ${path}`),
    };
}

test("rows left by an interrupted model change are discarded on the next start", async () => {
    const { found, queued } = await startAfter({ clearMetadata: true });
    expect(found).toEqual([]);
    expect(queued).toEqual(["modified kept.md"]);
});

test("(control) an ordinary start keeps the rows and queues only the deletion", async () => {
    const { found, queued } = await startAfter({ clearMetadata: false });
    expect(found.sort()).toEqual(["deleted.md", "kept.md"]);
    expect(queued).toEqual(["deleted deleted.md"]);
});

test("(control) notes that only errored are not queued again on every start", async () => {
    const { queued } = await startAfter({ clearMetadata: true, erroredPath: "kept.md" });
    expect(queued).toEqual([]);
});

// No note was ever indexed here, so an empty chunk database is not a lost one:
// queueing every note would retry the same failures on every start.
test("(control) errored notes with no stored rows are not queued again on every start", async () => {
    const { queued } = await startAfter({
        clearMetadata: true,
        erroredPath: "kept.md",
        dropChunkDatabase: true,
    });
    expect(queued).toEqual([]);
});

// The note metadata lives in its own database. When only the chunk database is
// lost (removed by the browser, or by hand), the next start opens a new empty
// one while the metadata still lists every note as indexed: no note would be
// indexed again, and none would ever be found.
test("a lost chunk database is rebuilt on the next start", async () => {
    const { found, queued } = await startAfter({ clearMetadata: false, dropChunkDatabase: true });
    expect(found).toEqual([]);
    expect(queued).toContain("modified kept.md");
});
