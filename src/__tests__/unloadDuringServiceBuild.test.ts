import { describe, expect, test, vi } from "vitest";

// Stand-in Plugin base that records what the instance registers with
// Obsidian; the other base classes only need to exist.
const registered: string[] = [];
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
    class PluginBase extends Base {
        registerView() { registered.push("view"); }
        addStatusBarItem() { registered.push("statusBar"); return document.createElement("div"); }
        addCommand() { registered.push("command"); }
        registerHoverLinkSource() { registered.push("hoverLinkSource"); }
        registerEditorSuggest() { registered.push("editorSuggest"); }
        registerEvent() { registered.push("event"); }
        register() {}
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

vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/orama.worker", () => ({ default: class {} }));

let finishBuild: (services: unknown) => void = () => {};
vi.mock("@/application/pluginServices", () => ({
    buildPluginServices: vi.fn(
        () => new Promise((resolve) => (finishBuild = resolve))
    ),
}));

import { of } from "rxjs";
import MainPlugin from "../main";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("unloading the plugin while its services are being built", () => {
    // Services are built in onLayoutReady and building awaits IndexedDB.
    // Obsidian does not wait for that when the plugin is disabled or
    // updated, so the build can finish in an instance already unloaded.
    test("the unloaded instance registers nothing, loads no model and closes what was built", async () => {
        const calls: string[] = [];
        const plugin = new MainPlugin(
            { appId: "vault", workspace: {}, vault: { configDir: ".obsidian" } } as never,
            { id: "similar-notes", version: "0.0.0" } as never
        );
        Object.assign(plugin as unknown as Record<string, unknown>, {
            settingsService: { get: () => ({ modelProvider: "builtin", modelId: "m" }) },
            ownSettingTab: { dispose: () => {} },
        });

        const start = (plugin as unknown as { initializeServices: () => Promise<void> }).initializeServices();
        await flush();
        plugin.onunload();
        await flush();
        registered.length = 0;

        finishBuild({
            noteRepository: {},
            indexedNotesMTimeStore: { close: () => calls.push("mtimes:close") },
            erroredNoteStore: { close: () => calls.push("errored:close") },
            modelService: {
                getDownloadProgress$: () => of(),
                getModelError$: () => of(),
                switchProvider: vi.fn(async () => calls.push("model:load")),
                dispose: () => calls.push("model:dispose"),
            },
            noteChunkRepository: { dispose: vi.fn(async () => calls.push("repo:dispose")) },
            noteChunkingService: {},
            similarNoteFinder: {},
            isExcluded: () => false,
            textSearchService: {},
            similarNoteCoordinator: {
                watchPendingIndexCount: () => ({ unsubscribe: () => {} }),
                watchVault: () => () => {},
                setWaiting: () => {},
                getNoteBottomViewModelObservable: () => of(),
                onFileOpen: async () => {},
            },
            leafViewCoordinator: { renderNotesOpenAtStartup: async () => {} },
            noteChangeQueue: {
                cleanup: () => calls.push("queue:cleanup"),
                getNotifiableChangeCount: () => 0,
            },
            noteIndexingService: {
                getNoteChangeCount$: () => of(0),
                stopLoop: () => {},
                startLoop: () => calls.push("startLoop"),
            },
        });
        await start.catch(() => {});
        await flush();

        expect(registered).toEqual([]);
        expect(calls).not.toContain("model:load");
        expect(calls).not.toContain("startLoop");
        expect(calls).toEqual(expect.arrayContaining([
            "repo:dispose", "queue:cleanup", "mtimes:close", "errored:close", "model:dispose",
        ]));
    });
});
