import { describe, expect, test, vi } from "vitest";
import log from "loglevel";

// The shared obsidian mock has no Plugin/view base classes; main.ts and the
// views it imports only need them to exist as classes here.
vi.mock("obsidian", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class Base {
        app: unknown;
        manifest: unknown;
        constructor(app?: unknown, manifest?: unknown) {
            this.app = Object.assign(app ?? {}, { loadLocalStorage: () => null, saveLocalStorage: () => undefined });
            this.manifest = manifest;
        }
    }
    // As in Obsidian: the plugin object holds the tab as `settingTab`, and
    // unload() clears that field before it calls onunload().
    class PluginBase extends Base {
        settingTab: unknown = null;
        addSettingTab(tab: unknown) { this.settingTab = tab; }
        addRibbonIcon() {}
        registerEvent() {}
        registerDomEvent() {}
        loadData() { return Promise.resolve({ lastPluginVersion: "0.0.0" }); }
        saveData() { return Promise.resolve(); }
        unload() {
            this.settingTab = null;
            (this as unknown as { onunload: () => void }).onunload();
        }
    }
    return {
        ...actual,
        Plugin: PluginBase,
        ItemView: Base,
        EditorSuggest: Base,
        SuggestModal: Base,
        FuzzySuggestModal: Base,
        Component: Base,
        MarkdownRenderer: { render: vi.fn() },
    };
});

// Worker modules are bundled inline at build time and need build-time
// constants; this test never starts a worker.
vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/orama.worker", () => ({ default: class {} }));

import { SimilarNotesSettingTab } from "../components/SimilarNotesSettingTab";
import MainPlugin from "../main";

describe("MainPlugin.onunload", () => {
    test("does not throw when the plugin is unloaded before its services were created", () => {
        // Disabling or updating the plugin before the workspace layout is
        // ready (or after service setup failed part way) unloads a plugin
        // whose services were never built.
        const plugin = new MainPlugin({} as never, { id: "similar-notes", version: "0.0.0" } as never);
        expect(() => plugin.onunload()).not.toThrow();
    });

    test("finishes disposing without logging an error when services were never created", async () => {
        const spy = vi.spyOn(log, "error").mockImplementation(() => {});
        const plugin = new MainPlugin({} as never, { id: "similar-notes", version: "0.0.0" } as never);
        plugin.onunload();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    test("stops the settings tab before the index is released", async () => {
        const calls: string[] = [];
        const dispose = vi.spyOn(SimilarNotesSettingTab.prototype, "dispose").mockImplementation(() => { calls.push("tab"); });
        const app = { workspace: { on: vi.fn(), onLayoutReady: vi.fn() }, vault: { on: vi.fn() } };
        const plugin = new MainPlugin(app as never, { id: "similar-notes", version: "0.0.0" } as never);
        await plugin.onload();
        Object.assign(plugin, {
            noteChunkRepository: { dispose: () => { calls.push("index"); return Promise.resolve(); } },
        });
        (plugin as unknown as { unload: () => void }).unload();
        expect(calls).toEqual(["tab", "index"]);
        dispose.mockRestore();
    });
});
