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
import MainPlugin from "../main";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A model change whose load fails (Ollama not running, a mistyped model
// name, no network) has already saved the new model in settings and cleared
// the note metadata, but the stored index still holds the old model's
// vectors. When the new model later loads (the next start, or a retry), the
// plugin must still index the notes with it, not stay stuck on the old index.
test("a model change that failed to load, then loads on the next start: indexing still runs", async () => {
    const vaultId = `failed-switch-${Math.random()}`;
    // The old model (2 dimensions) indexed one note.
    const seed = new OramaWorker();
    await seed.init(2, vaultId, false);
    await seed.putMulti([
        { path: "a.md", title: "a", content: "a", chunkIndex: 0, totalChunks: 1, embedding: [1, 0] },
    ]);

    const db = new OramaWorker();
    const calls: string[] = [];
    let newModelReachable = false;
    const gate = new ModelLoadGate({ setWaiting: () => {} });
    const plugin = new MainPlugin(
        {
            appId: vaultId,
            vault: {
                configDir: ".obsidian",
                adapter: { exists: vi.fn(async () => true), mkdir: vi.fn(async () => {}) },
            },
        } as never,
        { id: "similar-notes", version: "0.0.0" } as never
    );
    Object.assign(plugin as unknown as Record<string, unknown>, {
        modelLoadGate: gate,
        modelService: {
            // The new model has 3 dimensions.
            switchProvider: vi.fn(async () => {
                if (!newModelReachable) throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
            }),
            getVectorSize: () => 3,
        },
        settingsService: {
            get: () => ({ modelProvider: "ollama", modelId: "m", ollamaModel: "new-model" }),
        },
        noteIndexingService: {
            stopLoop: () => calls.push("stopLoop"),
            startLoop: () => calls.push("startLoop"),
            enqueueTitleBackfill: vi.fn(async () => {}),
        },
        noteChunkingService: { init: vi.fn(async () => {}) },
        noteChunkRepository: {
            init: (size: number, vault: string, loadExisting: boolean) => db.init(size, vault, loadExisting),
        },
        noteChangeQueue: { enqueueAllNotes: vi.fn(async () => calls.push("enqueueAll")) },
        indexedNotesMTimeStore: { getCurrentIndexedNoteCount: () => 1, clear: vi.fn(async () => calls.push("clearMTimes")) },
        erroredNoteStore: { clear: vi.fn(async () => {}) },
        ownSettingTab: { dispose: () => {}, setNoteChunkRepository: vi.fn(async () => {}) },
    });

    // Apply: the new model cannot be loaded right now.
    await plugin.changeModel("new-model");
    expect(calls).toContain("clearMTimes");
    expect(calls).not.toContain("startLoop");

    // The user starts Ollama and restarts Obsidian: startup init.
    newModelReachable = true;
    let startupError: unknown = null;
    await plugin.init("m", true, false).catch((e: unknown) => (startupError = e));
    await flush();

    expect(String(startupError)).toBe("null");
    // The discarded old index is rebuilt: every note is queued again.
    expect(calls.slice(calls.lastIndexOf("stopLoop"))).toEqual([
        "stopLoop",
        "clearMTimes",
        "enqueueAll",
        "startLoop",
    ]);
});
