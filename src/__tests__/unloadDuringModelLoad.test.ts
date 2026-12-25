import { describe, expect, test, vi } from "vitest";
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A plugin wired with fakes around the real ModelLoadGate. The model load
 * (switchProvider) stays pending until the test settles it, so the plugin
 * can be unloaded in the middle of it. Obsidian does not wait for a model
 * load when it unloads the plugin (disable, update).
 */
function setup() {
    const calls: string[] = [];
    let settle: { resolve: () => void; reject: (e: Error) => void } | null = null;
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
            switchProvider: vi.fn(
                () => new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
            ),
            getVectorSize: () => 384,
            dispose: () => calls.push("model:dispose"),
        },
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
            init: vi.fn(async () => calls.push("repo:init")),
            count: async () => 1,
            dispose: vi.fn(async () => calls.push("repo:dispose")),
        },
        noteChangeQueue: { enqueueAllNotes: vi.fn(async () => {}), cleanup: () => {} },
        indexedNotesMTimeStore: { getCurrentIndexedNoteCount: () => 1, clear: vi.fn(async () => {}), close: () => {} },
        erroredNoteStore: { clear: vi.fn(async () => {}), close: () => {} },
        ownSettingTab: { dispose: () => {}, setNoteChunkRepository: vi.fn(async () => {}) },
    });
    return { plugin, calls, load: () => settle! };
}

describe("unloading the plugin while the model loads", () => {
    // Obsidian does not wait for a running model load when it disables or
    // updates the plugin. A loop restarted in the unloaded instance would
    // index the queued notes against its closed stores.
    test.each([
        ["finishes", (l: { resolve: () => void }) => l.resolve()],
        ["is cancelled by the unload", (l: { reject: (e: Error) => void }) =>
            l.reject(new Error("Transformers model load was cancelled"))],
    ])("a startup load that %s afterwards neither opens the index nor starts the loop", async (_name, settleLoad) => {
        const { plugin, calls, load } = setup();

        const init = plugin.init("m", true, false);
        await flush();
        plugin.onunload();
        await flush();
        settleLoad(load());
        await init;
        await flush();

        const unloadedAt = calls.indexOf("stopLoop", 1);
        expect(calls.slice(unloadedAt)).not.toContain("repo:init");
        expect(calls.lastIndexOf("startLoop")).toBeLessThan(calls.lastIndexOf("stopLoop"));
    });

    test("unloading while the startup load opens the index does not start the loop", async () => {
        const { plugin, calls, load } = setup();
        let openIndex: () => void = () => {};
        const repo = (plugin as unknown as { noteChunkRepository: { init: unknown } }).noteChunkRepository;
        repo.init = vi.fn(() => new Promise<boolean>((resolve) => {
            calls.push("repo:init");
            openIndex = () => resolve(true);
        }));

        const init = plugin.init("m", true, false);
        await flush();
        load().resolve();
        await flush();
        plugin.onunload();
        await flush();
        openIndex();
        await init;
        await flush();

        expect(calls.lastIndexOf("startLoop")).toBeLessThan(calls.lastIndexOf("stopLoop"));
    });

    test.each([
        ["finishes", (l: { resolve: () => void }) => l.resolve()],
        ["is cancelled by the unload", (l: { reject: (e: Error) => void }) =>
            l.reject(new Error("Transformers model load was cancelled"))],
    ])("a retried download (reloadModel) that %s afterwards does not restart the loop", async (_name, settleLoad) => {
        const { plugin, calls, load } = setup();

        const reload = plugin.reloadModel();
        await flush();
        plugin.onunload();
        await flush();
        settleLoad(load());
        await reload;
        await flush();

        expect(calls.lastIndexOf("startLoop")).toBeLessThan(calls.lastIndexOf("stopLoop"));
    });
});
