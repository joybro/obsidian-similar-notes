import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import { NEVER, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { request, rows } = vi.hoisted(() => ({
    request: vi.fn(),
    rows: new Map<string, unknown[]>(),
}));

vi.mock("@/utils/requestWithTimeout", () => ({ requestUrlWithTimeout: request }));
vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/OramaNoteChunkRepository", () => ({
    OramaNoteChunkRepository: class {
        replaceByPath = async (path: string, chunks: unknown[]) => void rows.set(path, chunks);
        removeByPath = async (path: string) => rows.delete(path);
        getByPath = async (path: string) => rows.get(path) ?? [];
        count = async () => rows.size;
    },
}));

import { buildPluginServices, type PluginServices } from "../pluginServices";

const ANSWER = async ({ body }: { body: string }) => {
    const { input } = JSON.parse(body) as { input: string | string[] };
    const texts = Array.isArray(input) ? input : [input];
    return {
        status: 200,
        text: "",
        json: { data: texts.map((_, index) => ({ index, embedding: [1, 0] })) },
    };
};
const refused = async () => {
    throw new Error("net::ERR_CONNECTION_REFUSED");
};

const settings = {
    modelProvider: "openai",
    openaiUrl: "http://192.168.0.9:1234/v1",
    openaiModel: "m",
    excludeFolderPatterns: [],
    excludeRegexPatterns: [],
    excludeFrontmatterRules: [],
    includeFrontmatter: true,
    indexingDelaySeconds: 0,
};
let vaultNumber = 0;
let services: PluginServices;

// The plugin's own service graph on a model server that `request` plays; only
// the vector store is a map.
async function start(names: string[]) {
    const files = new Map(
        names.map((name) => [name, Object.assign(new TFile(name), { path: name, extension: "md", basename: name.slice(0, -3), stat: { mtime: 1 } })])
    );
    const app = {
        appId: `vault-${++vaultNumber}`,
        vault: {
            getMarkdownFiles: () => [...files.values()],
            getAbstractFileByPath: (path: string) => files.get(path) ?? null,
            getFileByPath: (path: string) => files.get(path) ?? null,
            cachedRead: async (file: TFile) => `Text of ${file.path}`,
            read: async (file: TFile) => `Text of ${file.path}`,
            on: () => ({}),
            offref: () => {},
        },
        metadataCache: { getFileCache: () => null, resolvedLinks: {}, on: () => ({}), offref: () => {} },
        workspace: { getActiveFile: () => null, on: () => ({}) },
    };
    const settingsService = {
        get: () => settings,
        update: async () => {},
        getNewSettingsObservable: () => NEVER,
        getRulesChangedElsewhere$: () => rulesChangedElsewhere$,
    };
    const settingTab = { setMTimeStore: () => {}, setErroredStore: () => {}, setModelService: () => {} };
    request.mockImplementation(ANSWER);
    services = await buildPluginServices(app as never, settingsService as never, settingTab as never);
    await services.modelService.switchProvider(settings as never);
    await services.noteChunkingService.init();
}
const rulesChangedElsewhere$ = new Subject<void>();
const errored = () => services.erroredNoteStore.getAllPaths().sort();
const indexed = () => [...rows.keys()].sort();

beforeEach(() => {
    request.mockReset();
    rows.clear();
});
afterEach(() => {
    services?.noteIndexingService.stopLoop();
    services?.noteChangeQueue.cleanup();
});

describe("notes that failed because the model server was not reached", () => {
    async function failAll(failure: () => Promise<unknown>) {
        await start(["a.md", "b.md"]);
        request.mockImplementation(failure);
        services.noteIndexingService.startLoop();
        await vi.waitFor(() => expect(errored()).toEqual(["a.md", "b.md"]), { timeout: 2000 });
        expect(indexed()).toEqual([]);
    }

    test("a search the server answers queues them again, and they are indexed", async () => {
        await failAll(refused);
        request.mockImplementation(ANSWER);
        await services.modelService.embedText("query");
        await vi.waitFor(() => expect(indexed()).toEqual(["a.md", "b.md"]), { timeout: 2000 });
        expect(errored()).toEqual([]);
    });

    test("a model load that works queues them again", async () => {
        await failAll(refused);
        request.mockImplementation(ANSWER);
        await services.modelService.switchProvider(settings as never);
        await vi.waitFor(() => expect(indexed()).toEqual(["a.md", "b.md"]), { timeout: 2000 });
    });

    test("still not reached: tried three times and errored again, not in a loop", async () => {
        await failAll(refused);
        request.mockClear();
        await services.noteChangeQueue.retryUnreachable();
        await vi.waitFor(() => expect(errored()).toEqual(["a.md", "b.md"]), { timeout: 2000 });
        const calls = request.mock.calls.length;
        expect(calls).toBe(6);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(request).toHaveBeenCalledTimes(calls);
    });

    test("two answers at once queue each note once", async () => {
        await failAll(refused);
        services.noteIndexingService.stopLoop();
        await Promise.all([
            services.noteChangeQueue.retryUnreachable(),
            services.noteChangeQueue.retryUnreachable(),
        ]);
        expect(services.noteChangeQueue.getFileChangeCount()).toBe(2);
    });

    // The server was reached: the note itself may be what it fails on.
    test.each([500, 400])("a server that answered %i: they wait for Retry errored", async (status) => {
        if (status === 400) {
            await failAll(async () => ({ status, text: "x", json: {} }));
        } else {
            // A 5xx pauses the loop between attempts (indexingPause.test.ts),
            // so these entries are written as three failed attempts leave them.
            await start(["a.md", "b.md"]);
            services.noteChangeQueue.pollFileChanges(2);
            for (const path of ["a.md", "b.md"]) {
                const error = `Failed to generate embeddings: ${status}. x`;
                await services.erroredNoteStore.set(path, { error, attempts: 3, mtime: 1 });
            }
            services.noteIndexingService.startLoop();
        }
        request.mockImplementation(ANSWER);
        await services.modelService.embedText("query");
        await services.noteChangeQueue.retryUnreachable();
        expect(services.noteChangeQueue.getFileChangeCount()).toBe(0);
        expect(errored()).toEqual(["a.md", "b.md"]);
        await services.noteChangeQueue.retryErrored();
        await vi.waitFor(() => expect(indexed()).toEqual(["a.md", "b.md"]), { timeout: 2000 });
    });
});

test("the queue hears that another device changed the rules", async () => {
    await start([]);
    const heard = vi.spyOn(services.noteChangeQueue, "releaseHeld");
    rulesChangedElsewhere$.next();
    expect(heard).toHaveBeenCalledTimes(1);
});
