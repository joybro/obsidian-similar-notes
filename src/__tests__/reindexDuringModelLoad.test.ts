import { describe, expect, test, vi } from "vitest";
import { ModelLoadGate } from "@/application/ModelLoadGate";
import type { EmptyReason } from "@/components/emptyStateText";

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

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A plugin wired with fakes around the real ModelLoadGate. The model load
 * (switchProvider) stays pending until `finishLoad` is called; the vector
 * size is only known after that, as in the real providers.
 */
function setup() {
    let finishLoad: () => void = () => {};
    let loaded = false;
    const panelStates: (EmptyReason | null)[] = [];
    const gate = new ModelLoadGate({
        setWaiting: (reason) => panelStates.push(reason),
    });
    const calls: string[] = [];

    const modelService = {
        switchProvider: vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    finishLoad = () => {
                        loaded = true;
                        resolve();
                    };
                })
        ),
        getVectorSize: () => {
            if (!loaded) {
                throw new Error("Transformers model not loaded");
            }
            return 384;
        },
    };

    const plugin = new MainPlugin(
        {
            appId: "vault",
            vault: {
                configDir: ".obsidian",
                adapter: {
                    exists: vi.fn(async () => true),
                    mkdir: vi.fn(async () => {}),
                },
            },
        } as never,
        { id: "similar-notes", version: "0.0.0" } as never
    );
    Object.assign(plugin as unknown as Record<string, unknown>, {
        modelLoadGate: gate,
        modelService,
        settingsService: {
            get: () => ({ modelProvider: "builtin", modelId: "m", useGPU: false }),
        },
        noteIndexingService: {
            stopLoop: () => calls.push("stopLoop"),
            startLoop: () => calls.push("startLoop"),
            enqueueTitleBackfill: vi.fn(async () => {}),
        },
        noteChunkingService: { init: vi.fn(async () => {}) },
        noteChunkRepository: {
            init: vi.fn(async (_size: number, _vault: string, loadExisting: boolean) => {
                calls.push(loadExisting ? "repo:load" : "repo:fresh");
            }),
        },
        noteChangeQueue: {
            enqueueAllNotes: vi.fn(async () => calls.push("enqueueAll")),
        },
        indexedNotesMTimeStore: { clear: vi.fn(async () => calls.push("clearMTimes")) },
        erroredNoteStore: { clear: vi.fn(async () => {}) },
        settingTab: { setNoteChunkRepository: vi.fn(async () => {}) },
    });

    return { plugin, gate, panelStates, calls, finishLoad: () => finishLoad() };
}

describe("reindex while the model is loading", () => {
    test("keeps the panel on the waiting line until the model has loaded", async () => {
        const { plugin, panelStates, finishLoad } = setup();

        const startup = plugin.init("m", true, false);
        await flush();
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });

        // "Reindex all notes" pressed while the model is still downloading.
        const reindex = plugin.reindexNotes();
        await flush();

        // The panel still waits: it must not search a model that isn't there.
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });

        finishLoad();
        await startup;
        await reindex;
        expect(panelStates.at(-1)).toBeNull();
    });

    test("runs the reindex after the load instead of failing", async () => {
        const { plugin, calls, finishLoad } = setup();

        const startup = plugin.init("m", true, false);
        await flush();
        const reindex = plugin.reindexNotes();
        await flush();
        finishLoad();
        await startup;

        await expect(reindex).resolves.toBeUndefined();
        // The reindex opens a fresh index and queues every note, after the
        // startup load has opened the existing one.
        expect(calls.indexOf("repo:fresh")).toBeGreaterThan(calls.indexOf("repo:load"));
        expect(calls).toContain("enqueueAll");
        expect(calls.at(-1)).toBe("startLoop");
    });

    test("also waits for a model reload (GPU setting change)", async () => {
        const { plugin, panelStates, calls, finishLoad } = setup();

        const reload = plugin.reloadModel();
        await flush();
        const reindex = plugin.reindexNotes();
        await flush();
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });
        expect(calls).not.toContain("clearMTimes");

        finishLoad();
        await reload;
        await expect(reindex).resolves.toBeUndefined();
        expect(panelStates.at(-1)).toBeNull();
    });

    test("reindexes at once when no model load is running", async () => {
        const { plugin, calls, finishLoad } = setup();

        const startup = plugin.init("m", true, false);
        finishLoad();
        await startup;
        calls.length = 0;

        await plugin.reindexNotes();
        expect(calls).toEqual(["clearMTimes", "stopLoop", "repo:fresh", "enqueueAll", "startLoop"]);
    });
});
