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
    // One entry per switchProvider call; the provider in use is the last one.
    const loads: { done: boolean; resolve: () => void; reject: (e: Error) => void }[] = [];
    const panelStates: (EmptyReason | null)[] = [];
    const gate = new ModelLoadGate({
        setWaiting: (reason) => panelStates.push(reason),
    });
    const calls: string[] = [];

    const modelService = {
        switchProvider: vi.fn(
            () =>
                new Promise<void>((resolve, reject) => {
                    const load = {
                        done: false,
                        resolve: () => {
                            load.done = true;
                            resolve();
                        },
                        reject,
                    };
                    loads.push(load);
                })
        ),
        getVectorSize: () => {
            if (!loads.at(-1)?.done) {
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
            settleTypedRules: () => {},
            enqueueAllNotes: vi.fn(async () => calls.push("enqueueAll")),
        },
        indexedNotesMTimeStore: { getCurrentIndexedNoteCount: () => 1, clear: vi.fn(async () => calls.push("clearMTimes")) },
        erroredNoteStore: { clear: vi.fn(async () => {}) },
        ownSettingTab: { dispose: () => {}, setNoteChunkRepository: vi.fn(async () => {}) },
    });

    return { plugin, gate, panelStates, calls, loads, finishLoad: () => loads.at(-1)?.resolve() };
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

        await expect(reindex).resolves.toBe(true);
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
        await expect(reindex).resolves.toBe(true);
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

describe("a model load replaced by a newer one", () => {
    test("failing late does not put the new model's panel on the failure line", async () => {
        const { plugin, panelStates, loads } = setup();

        // The first load waits on a server that doesn't answer.
        const first = plugin.init("m", true, false);
        await flush();
        // The user switches models meanwhile.
        const second = plugin.changeModel("n");
        await flush();
        expect(loads).toHaveLength(2);

        // The first load gives up (request time limit).
        loads[0].reject(new Error("Request timed out"));
        await first;
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });

        loads[1].resolve();
        await second;
        // The new model loaded: the panel searches again.
        expect(panelStates.at(-1)).toBeNull();
    });

    test("finishing late neither ends the new load's waiting line nor opens the index", async () => {
        const { plugin, panelStates, calls, loads } = setup();

        const first = plugin.init("m", true, false);
        await flush();
        const second = plugin.changeModel("n");
        await flush();

        loads[0].resolve();
        await first;
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });
        expect(calls).not.toContain("repo:load");

        loads[1].resolve();
        await second;
        expect(panelStates.at(-1)).toBeNull();
        expect(calls.filter((c) => c.startsWith("repo:"))).toEqual(["repo:fresh"]);
    });

    test("a replaced GPU reload does not end the newer load", async () => {
        const { plugin, panelStates, loads } = setup();

        const reload = plugin.reloadModel();
        await flush();
        const change = plugin.changeModel("n");
        await flush();

        loads[0].reject(new Error("GPU lost"));
        await reload;
        expect(panelStates.at(-1)).toEqual({ kind: "loading" });

        loads[1].resolve();
        await change;
        expect(panelStates.at(-1)).toBeNull();
    });
});
