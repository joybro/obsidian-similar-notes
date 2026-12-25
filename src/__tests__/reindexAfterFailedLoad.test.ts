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

import MainPlugin from "../main";

// The model could not be loaded at start (Ollama not running yet). The user
// starts Ollama and picks "Reindex all" (command or status-bar menu). The
// reindex must load the model and rebuild the index, not fail silently on
// "model not loaded" with the note metadata already cleared.
test("Reindex all after a failed model load loads the model and queues every note", async () => {
    let reachable = false;
    let loaded = false;
    const calls: string[] = [];
    const gate = new ModelLoadGate({ setWaiting: () => {} });
    const plugin = new MainPlugin(
        {
            appId: "vault",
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
            switchProvider: vi.fn(async () => {
                if (!reachable) throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
                loaded = true;
            }),
            getVectorSize: () => {
                if (!loaded) throw new Error("Ollama model not loaded");
                return 3;
            },
        },
        settingsService: {
            get: () => ({ modelProvider: "ollama", modelId: "m", ollamaModel: "m" }),
        },
        noteIndexingService: {
            stopLoop: () => calls.push("stopLoop"),
            startLoop: () => calls.push("startLoop"),
            enqueueTitleBackfill: vi.fn(async () => {}),
        },
        noteChunkingService: { init: vi.fn(async () => {}) },
        noteChunkRepository: { init: vi.fn(async () => false) },
        noteChangeQueue: { settleTypedRules: vi.fn(() => calls.push("settle")), enqueueAllNotes: vi.fn(async () => calls.push("enqueueAll")) },
        indexedNotesMTimeStore: { getCurrentIndexedNoteCount: () => 1, clear: vi.fn(async () => calls.push("clearMTimes")) },
        erroredNoteStore: { clear: vi.fn(async () => {}) },
        ownSettingTab: { dispose: () => {}, setNoteChunkRepository: vi.fn(async () => {}) },
    });

    // Start: the model load fails, the panel holds the failure line.
    await plugin.init("m", true, false);
    expect(calls).not.toContain("startLoop");

    // Reindex while Ollama is still down: the load fails again and the
    // command must not report a reindex that never started.
    expect(await plugin.reindexNotes()).toBe(false);
    expect(calls).not.toContain("enqueueAll");

    reachable = true;
    let reindexError: unknown = null;
    let started: boolean | null = null;
    await plugin
        .reindexNotes()
        .then((r) => (started = r))
        .catch((e: unknown) => (reindexError = e));

    expect(String(reindexError)).toBe("null");
    expect(started).toBe(true);
    expect(calls).toContain("enqueueAll");
    expect(calls).toContain("settle");
    expect(calls.indexOf("settle")).toBeLessThan(calls.indexOf("clearMTimes"));
    expect(calls[calls.length - 1]).toBe("startLoop");
});
