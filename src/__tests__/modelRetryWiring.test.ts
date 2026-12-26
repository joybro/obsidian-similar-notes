import { afterEach, describe, expect, test, vi } from "vitest";

const { host, built } = vi.hoisted(() => ({
    host: {
        statusBarItem: null as HTMLElement | null,
        menuItems: new Map<string, () => void>(),
        cleanups: [] as (() => void)[],
    },
    built: { services: {}, provider: "openai", openaiUrl: undefined as string | undefined },
}));

// Stand-in host: a Plugin base whose DOM events, status bar item and menu
// behave as Obsidian's do; the other base classes only need to exist.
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
    class PluginBase extends Base {
        async loadData() {
            return { modelProvider: built.provider, modelId: "m", openaiUrl: built.openaiUrl, lastPluginVersion: "1.0.0" };
        }
        async saveData() {}
        addSettingTab() {}
        addRibbonIcon() {}
        addCommand() {}
        addStatusBarItem() {
            host.statusBarItem = document.createElement("div");
            return host.statusBarItem;
        }
        registerView() {}
        registerHoverLinkSource() {}
        registerEditorSuggest() {}
        registerEvent() {}
        registerDomEvent(target: EventTarget, type: string, listener: () => void) {
            target.addEventListener(type, listener);
            host.cleanups.push(() => target.removeEventListener(type, listener));
        }
        register(cleanup: () => void) {
            host.cleanups.push(cleanup);
        }
    }
    class Menu {
        addItem(build: (item: unknown) => void) {
            let title = "";
            const item = {
                setTitle: (t: string) => {
                    title = t;
                    host.menuItems.set(title, () => {});
                    return item;
                },
                setIsLabel: () => item,
                setIcon: () => item,
                onClick: (action: () => void) => {
                    host.menuItems.set(title, action);
                    return item;
                },
            };
            build(item);
            return this;
        }
        addSeparator() {
            return this;
        }
        showAtMouseEvent() {
            return this;
        }
    }
    return {
        ...actual,
        Plugin: PluginBase,
        Menu,
        ItemView: Base,
        EditorSuggest: Base,
        SuggestModal: Base,
        FuzzySuggestModal: Base,
        Component: Base,
        debounce: (run: unknown) => run,
        MarkdownRenderer: { render: vi.fn() },
    };
});

vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/orama.worker", () => ({ default: class {} }));
vi.mock("@/application/pluginServices", () => ({
    buildPluginServices: async () => built.services,
}));

import { BehaviorSubject, NEVER, of } from "rxjs";
import { TextSearchService } from "@/domain/service/TextSearchService";
import MainPlugin from "../main";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const NO_SERVER = "net::ERR_CONNECTION_REFUSED";

// Starts the real plugin (onload, layout ready, services, first model load)
// on a model service whose load fails with `failure.message` until it is null.
async function startPlugin(message: string, provider = "openai") {
    built.provider = provider;
    const failure = { message: message as string | null };
    const modelError$ = new BehaviorSubject<string | null>(null);
    let loads = 0;
    let noteRetries = 0;
    let indexOpen = false;
    let watchingVault = false;
    // Whether each opening of the index kept the stored rows.
    const keptStored: boolean[] = [];
    const held: unknown[] = [];
    let searchPatterns: (() => string[][]) | undefined;
    const modelService = {
        getDownloadProgress$: () => NEVER,
        getModelError$: () => modelError$,
        switchProvider: async () => {
            loads++;
            if (failure.message !== null) {
                modelError$.next("the load failed");
                throw new Error(failure.message);
            }
            modelError$.next(null);
        },
        getVectorSize: () => 2,
        countTokens: async () => 1,
        getMaxTokens: () => 100,
        embedText: async () => [1, 0],
        dispose: () => {},
    };
    const noteChunkRepository = {
        init: async (_size: number, _vault: string, keepStored: boolean) => {
            keptStored.push(keepStored);
            return (indexOpen = true);
        },
        count: async () => 1,
        dispose: async () => {},
        getByPath: async () => [],
        findSimilarChunks: async () => {
            if (!indexOpen) throw new Error("index not open");
            return [{ chunk: { path: "a.md", title: "a", content: "x", chunkIndex: 0 }, score: 0.9 }];
        },
    };
    const textSearchService = new TextSearchService(noteChunkRepository as never, modelService as never);
    built.services = {
        noteRepository: {},
        indexedNotesMTimeStore: { getCurrentIndexedNoteCount: () => 1, close: () => {} },
        erroredNoteStore: { getCurrentErroredCount: () => 0, close: () => {} },
        modelService,
        noteChunkRepository,
        noteChunkingService: { init: async () => {} },
        similarNoteFinder: {},
        isExcluded: () => false,
        textSearchService,
        similarNoteCoordinator: {
            watchPendingIndexCount: (_count: unknown, _queued: unknown, patterns?: () => string[][]) => {
                searchPatterns = patterns;
                return { unsubscribe: () => {} };
            },
            watchVault: () => {
                watchingVault = true;
                return () => void (watchingVault = false);
            },
            setWaiting: (reason: unknown) => void held.push(reason),
            getNoteBottomViewModelObservable: () => NEVER,
        },
        leafViewCoordinator: { renderNotesOpenAtStartup: async () => {}, onUnload: async () => {} },
        noteChangeQueue: {
            getNotifiableChangeCount: () => 0,
            contentPatterns: () => [["before"], ["typed"]],
            retryUnreachable: async () => void noteRetries++,
            cleanup: () => {},
        },
        noteIndexingService: {
            getNoteChangeCount$: () => of(0),
            stopLoop: () => {},
            startLoop: () => {},
            enqueueTitleBackfill: async () => {},
        },
    };

    let layoutReady: () => Promise<void> = async () => {};
    const plugin = new MainPlugin(
        {
            appId: "vault",
            workspace: {
                on: () => ({}),
                onLayoutReady: (ready: () => Promise<void>) => (layoutReady = ready),
            },
            vault: {
                configDir: ".obsidian",
                on: () => ({}),
                adapter: { exists: async () => true, mkdir: async () => {} },
            },
        } as never,
        { id: "similar-notes", version: "1.0.0" } as never
    );
    await plugin.onload();
    host.cleanups.push(() => plugin.onunload());
    await layoutReady();
    await flush();
    expect(loads).toBe(1);

    return {
        loads: () => loads,
        noteRetries: () => noteRetries,
        watchingVault: () => watchingVault,
        keptStored,
        held,
        searchPatterns: () => searchPatterns?.(),
        serverBack: () => (failure.message = null),
        search: () => textSearchService.findSimilarNotesFromText("query"),
        openStatusBarMenu: async () => {
            host.menuItems.clear();
            host.statusBarItem?.dispatchEvent(new MouseEvent("click"));
            await flush();
            return host.menuItems;
        },
    };
}

afterEach(async () => {
    for (const cleanup of host.cleanups.splice(0).reverse()) cleanup();
    await flush();
});

test("the panel follows vault changes until the plugin is turned off", async () => {
    const plugin = await startPlugin(NO_SERVER);
    expect(plugin.watchingVault()).toBe(true);
    for (const cleanup of host.cleanups.splice(0).reverse()) cleanup();
    expect(plugin.watchingVault()).toBe(false);
});

test("the open note's search hides what the index hides while a content pattern is changed", async () => {
    const plugin = await startPlugin(NO_SERVER);
    expect(plugin.searchPatterns()).toEqual([["before"], ["typed"]]);
});

describe("after the plugin's first model load reached no server", () => {
    test("a text search starts the load again and returns results once the server is back", async () => {
        const plugin = await startPlugin(NO_SERVER);
        plugin.serverBack();
        const outcome = await plugin.search().then(
            (result) => result.similarNotes.map((note) => note.path),
            (error: unknown) => String(error)
        );
        expect(outcome).toEqual(["a.md"]);
        expect(plugin.loads()).toBe(2);
    });

    test("the network coming back starts the load again, once", async () => {
        const plugin = await startPlugin(NO_SERVER);
        plugin.serverBack();
        window.dispatchEvent(new Event("online"));
        await flush();
        expect(plugin.loads()).toBe(2);
        // The notes that could not be embedded meanwhile are tried again too.
        expect(plugin.noteRetries()).toBe(1);
        // The model is loaded now: nothing is left to retry.
        window.dispatchEvent(new Event("online"));
        await flush();
        expect(plugin.loads()).toBe(2);
    });

    test("the status bar menu offers Retry, which starts the load again", async () => {
        const plugin = await startPlugin(NO_SERVER);
        plugin.serverBack();
        const items = await plugin.openStatusBarMenu();
        expect([...items.keys()]).toContain("Retry");
        items.get("Retry")?.();
        await flush();
        expect(plugin.loads()).toBe(2);
    });
});

test("a first load the server refused is not offered for Retry in the status bar menu", async () => {
    const plugin = await startPlugin("Failed to generate embedding: 401. {}");
    const items = await plugin.openStatusBarMenu();
    expect([...items.keys()]).toEqual(["Similar Notes", "⚠ the load failed", "Settings"]);
});

test("a first load that met a limit names OpenAI only at its own address", async () => {
    for (const [url, server] of [[undefined, "OpenAI"], ["http://localhost:1234/v1", null]] as const) {
        built.openaiUrl = url;
        const plugin = await startPlugin("Failed to generate embeddings: 429. {}");
        expect(plugin.held.at(-1)).toEqual({ kind: "limit-reached", limit: "usage", server, scope: "load" });
    }
    built.openaiUrl = undefined;
});

test("a first load the Ollama server refused is offered for Retry, though opening a note does not load it again", async () => {
    const plugin = await startPlugin("Failed to generate embedding: HTTP 404. x", "ollama");
    plugin.serverBack();
    window.dispatchEvent(new Event("online"));
    await flush();
    expect(plugin.loads()).toBe(1);
    const items = await plugin.openStatusBarMenu();
    expect([...items.keys()]).toContain("Retry");
    items.get("Retry")?.();
    await flush();
    expect(plugin.loads()).toBe(2);
});

test("a first load the Ollama server answered with an HTTP error is offered for Retry, which starts it again", async () => {
    const plugin = await startPlugin("Failed to generate embedding: HTTP 503. x", "ollama");
    plugin.serverBack();
    const items = await plugin.openStatusBarMenu();
    expect([...items.keys()]).toEqual(["Similar Notes", "⚠ the load failed", "Retry", "Settings"]);
    expect(plugin.keptStored).toEqual([]);
    items.get("Retry")?.();
    await flush();
    expect(plugin.loads()).toBe(2);
    // Retry opens the stored index as a start does; it does not empty it.
    expect(plugin.keptStored).toEqual([true]);
});
