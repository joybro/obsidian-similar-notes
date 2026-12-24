import { describe, it, expect, vi, beforeEach } from "vitest";
import { BehaviorSubject } from "rxjs";

// Shared sink so tests can inspect the titles rendered into the status-bar menu.
const { capturedTitles, capturedNotices, capturedActions } = vi.hoisted(() => ({
    capturedTitles: [] as string[],
    capturedNotices: [] as string[],
    capturedActions: new Map<string, () => void>(),
}));

// StatusBarView pulls Menu/Notice/setIcon/setTooltip from obsidian. Provide just
// enough of that surface for construction + dispose, and record menu item titles.
vi.mock("obsidian", () => ({
    Platform: { isMobile: false },
    Menu: class {
        addItem(cb?: (item: unknown) => void) {
            let title = "";
            const item = {
                setTitle(t: string) {
                    title = t;
                    capturedTitles.push(t);
                    return item;
                },
                setIsLabel() {
                    return item;
                },
                setIcon() {
                    return item;
                },
                onClick(action: () => void) {
                    capturedActions.set(title, action);
                    return item;
                },
            };
            cb?.(item);
            return this;
        }
        addSeparator() {
            return this;
        }
        showAtMouseEvent() {
            return this;
        }
    },
    Notice: class {
        constructor(message: string) { capturedNotices.push(message); }
    },
    setIcon: vi.fn(),
    setTooltip: vi.fn(),
}));

import { StatusBarView, type StatusBarViewConfig } from "../StatusBarView";
import { ModelLoadGate } from "@/application/ModelLoadGate";
import { ProviderRequestTimeoutError } from "@/utils/requestWithTimeout";

function createFakeStatusBarItem() {
    return {
        addClass: vi.fn(),
        removeClass: vi.fn(),
        empty: vi.fn(),
        createSpan: vi.fn(() => ({})),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        remove: vi.fn(),
    };
}

function createConfig() {
    const statusBarItem = createFakeStatusBarItem();
    const downloadProgress$ = new BehaviorSubject<number>(100);
    const noteChangeCount$ = new BehaviorSubject<number>(0);
    const modelError$ = new BehaviorSubject<string | null>(null);
    const erroredCount$ = new BehaviorSubject<number>(0);

    const config = {
        plugin: { addStatusBarItem: () => statusBarItem },
        app: {
            vault: { getMarkdownFiles: () => [] },
            commands: { executeCommandById: vi.fn() },
        },
        noteChangeCount$,
        getNotifiableChangeCount: () => noteChangeCount$.value,
        downloadProgress$,
        modelError$,
        indexedNotesMTimeStore: {
            getCurrentIndexedNoteCount: () => 0,
            getAllPaths: () => [] as string[],
        },
        erroredNoteStore: {
            getErroredCount$: () => erroredCount$,
            getAllPaths: () => [] as string[],
        },
        noteChunkRepository: { count: async () => 0 },
        modelService: {
            getCurrentModelId: () => "m",
            getCurrentProviderType: () => "builtin",
        },
        onRetry: vi.fn(),
        onOpenSettings: vi.fn(),
    } as unknown as StatusBarViewConfig;

    return {
        config,
        statusBarItem,
        downloadProgress$,
        noteChangeCount$,
        modelError$,
        erroredCount$,
    };
}

describe("StatusBarView cleanup (issue #8 — leaked subscriptions/listeners on reload)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("subscribes to all observables on construction", () => {
        const { config, downloadProgress$, noteChangeCount$, modelError$ } = createConfig();

        new StatusBarView(config);

        expect(downloadProgress$.observed).toBe(true);
        expect(noteChangeCount$.observed).toBe(true);
        expect(modelError$.observed).toBe(true);
    });

    it("unsubscribes from all observables on dispose()", () => {
        const { config, downloadProgress$, noteChangeCount$, modelError$ } = createConfig();

        const view = new StatusBarView(config);
        view.dispose();

        // Dangling subscriptions keep the StatusBarView (and its DOM node) alive
        // across plugin reloads.
        expect(downloadProgress$.observed).toBe(false);
        expect(noteChangeCount$.observed).toBe(false);
        expect(modelError$.observed).toBe(false);
    });

    it("removes the click listener on dispose()", () => {
        const { config, statusBarItem } = createConfig();

        const view = new StatusBarView(config);
        const [event, handler] = statusBarItem.addEventListener.mock.calls[0];
        view.dispose();

        expect(statusBarItem.removeEventListener).toHaveBeenCalledWith(event, handler);
    });
});

describe("StatusBarView errored count (indexing-status spec §4.7)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capturedTitles.length = 0;
        capturedActions.clear();
    });

    it("shows the errored count and retry action when there are errored notes", async () => {
        const { config, statusBarItem, erroredCount$ } = createConfig();
        const files = ["a.md", "b.md"].map((path) => ({ path }));
        (
            config.app as unknown as {
                vault: { getMarkdownFiles: () => { path: string }[] };
            }
        ).vault.getMarkdownFiles = () => files;
        (
            config.erroredNoteStore as unknown as {
                getAllPaths: () => string[];
            }
        ).getAllPaths = () => ["a.md", "b.md"];
        const view = new StatusBarView(config);
        erroredCount$.next(2);

        // Trigger the click handler that opens the (async) menu.
        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);

        await vi.waitFor(() => {
            expect(capturedTitles.some((t) => /\(2 errored\)/.test(t))).toBe(true);
            expect(capturedTitles).toContain("Retry errored");
        });
        const retry = capturedActions.get("Retry errored");
        expect(retry).toBeDefined();
        retry?.();
        expect(config.app.commands.executeCommandById).toHaveBeenCalledWith(
            "similar-notes:retry-errored-notes"
        );

        view.dispose();
    });
    it("leaves out errored entries of deleted or excluded notes, like the settings list", async () => {
        const { config, statusBarItem, erroredCount$ } = createConfig();
        const files = ["a.md", "Private/c.md"].map((path) => ({ path }));
        (
            config.app as unknown as {
                vault: { getMarkdownFiles: () => { path: string }[] };
            }
        ).vault.getMarkdownFiles = () => files;
        (
            config.indexedNotesMTimeStore as unknown as {
                getAllPaths: () => string[];
            }
        ).getAllPaths = () => ["a.md"];
        // One entry for a note excluded after it errored, one for a note
        // deleted while the plugin was off: neither is Errored any more.
        (
            config.erroredNoteStore as unknown as {
                getAllPaths: () => string[];
            }
        ).getAllPaths = () => ["Private/c.md", "gone.md"];
        (
            config as unknown as { isExcluded: (p: string) => boolean }
        ).isExcluded = (p) => p.startsWith("Private/");
        const view = new StatusBarView(config);
        erroredCount$.next(2);

        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);

        await vi.waitFor(() => {
            expect(capturedTitles).toContain("Indexed: 1/1 notes (0 chunks)");
        });
        expect(capturedTitles.some((t) => /errored/i.test(t))).toBe(false);

        view.dispose();
    });
});

describe("StatusBarView model line names the active provider", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capturedTitles.length = 0;
    });

    it.each([
        ["builtin", "Built-in Models"],
        ["ollama", "Ollama"],
        ["openai", "OpenAI / Compatible"],
        ["gemini", "Google Gemini"],
    ])("provider %s is labeled %s", async (providerType, label) => {
        const { config, statusBarItem } = createConfig();
        (
            config.modelService as unknown as {
                getCurrentProviderType: () => string;
            }
        ).getCurrentProviderType = () => providerType;
        const view = new StatusBarView(config);

        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);

        await vi.waitFor(() => {
            expect(capturedTitles).toContain(`Model: m (${label})`);
        });

        view.dispose();
    });
});

describe("StatusBarView indexed count leaves out excluded notes", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capturedTitles.length = 0;
    });

    it("counts only notes the exclusion rules do not match", async () => {
        const { config, statusBarItem } = createConfig();
        const files = ["a.md", "b.md", "Private/c.md"].map((path) => ({
            path,
        }));
        (
            config.app as unknown as {
                vault: { getMarkdownFiles: () => { path: string }[] };
            }
        ).vault.getMarkdownFiles = () => files;
        (
            config.indexedNotesMTimeStore as unknown as {
                getAllPaths: () => string[];
            }
        ).getAllPaths = () => ["a.md", "b.md"];
        (
            config as unknown as { isExcluded: (p: string) => boolean }
        ).isExcluded = (p) => p.startsWith("Private/");
        const view = new StatusBarView(config);

        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);

        await vi.waitFor(() => {
            expect(capturedTitles).toContain("Indexed: 2/2 notes (0 chunks)");
        });

        view.dispose();
    });

    it("leaves a newly excluded note out of the indexed count before Apply rules", async () => {
        const { config, statusBarItem } = createConfig();
        const files = ["a.md", "b.md", "Private/c.md"].map((path) => ({
            path,
        }));
        (
            config.app as unknown as {
                vault: { getMarkdownFiles: () => { path: string }[] };
            }
        ).vault.getMarkdownFiles = () => files;
        // Private/c.md was indexed before the rule was added, so its mtime
        // entry is still in the store until the rules are applied.
        (
            config.indexedNotesMTimeStore as unknown as {
                getCurrentIndexedNoteCount: () => number;
                getAllPaths: () => string[];
            }
        ).getCurrentIndexedNoteCount = () => 3;
        (
            config.indexedNotesMTimeStore as unknown as {
                getAllPaths: () => string[];
            }
        ).getAllPaths = () => ["a.md", "b.md", "Private/c.md"];
        (
            config as unknown as { isExcluded: (p: string) => boolean }
        ).isExcluded = (p) => p.startsWith("Private/");
        const view = new StatusBarView(config);

        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);

        await vi.waitFor(() => {
            expect(capturedTitles).toContain("Indexed: 2/2 notes (0 chunks)");
        });

        view.dispose();
    });
});


describe("제목 백필과 일반 색인의 진행 알림", () => {
    async function drain(titleCount: number, bodyCount: number) {
        const { NoteChangeQueue } = await import("@/infrastructure/noteChangeQueue");
        const { NoteIndexingLoop } = await import("@/application/NoteIndexingLoop");
        const queue = new NoteChangeQueue(
            {} as never, {} as never, {} as never, {} as never, {} as never
        );
        queue.enqueue([
            ...Array.from({ length: titleCount }, (_, i) => ({
                path: `title-${i}.md`, reason: "title-backfill" as const,
            })),
            ...Array.from({ length: bodyCount }, (_, i) => ({
                path: `body-${i}.md`, reason: "modified" as const,
            })),
        ]);
        const { config, noteChangeCount$, statusBarItem } = createConfig();
        config.getNotifiableChangeCount = () => queue.getNotifiableChangeCount();
        noteChangeCount$.next(queue.getFileChangeCount());
        capturedNotices.length = 0;
        const view = new StatusBarView(config);
        const processed: string[] = [];
        const loop = new NoteIndexingLoop(queue, async (change) => {
            processed.push(change.path);
        }, () => true, (count) => noteChangeCount$.next(count));
        try {
            expect(statusBarItem.createSpan).toHaveBeenCalledWith({
                text: ` ${titleCount + bodyCount} to index`,
            });
            loop.start();
            await vi.waitFor(() => expect(noteChangeCount$.value).toBe(0));
            expect(processed).toHaveLength(titleCount + bodyCount);
            return [...capturedNotices];
        } finally {
            loop.stop();
            view.dispose();
        }
    }

    it("제목만 3200건이면 상태 표시를 유지하고 팝업은 띄우지 않는다", async () => {
        expect(await drain(3200, 0)).toEqual([]);
    });

    it("본문 350건은 기존 100개 단위 알림을 유지한다", async () => {
        expect(await drain(0, 350)).toEqual([
            "Similar Notes: 300 notes remaining to index",
            "Similar Notes: 200 notes remaining to index",
            "Similar Notes: 100 notes remaining to index",
        ]);
    });

    it("백필 3200건과 본문 350건이 섞여도 본문 수만 알린다", async () => {
        expect(await drain(3200, 350)).toEqual([
            "Similar Notes: 300 notes remaining to index",
            "Similar Notes: 200 notes remaining to index",
            "Similar Notes: 100 notes remaining to index",
        ]);
    });
});

// The menu's Retry starts the failed model load again. It is offered exactly
// when opening a note would start that load again too (ModelLoadGate holds
// the load: a server that was not reached, any provider, or a failed
// built-in download), and for the Ollama errors it always was.
describe("StatusBarView error menu offers Retry when the failed load can be tried again", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capturedTitles.length = 0;
        capturedActions.clear();
    });

    const again = async (): Promise<void> => {};

    // The gate after a load of `provider` failed with `error`, as main.ts reports it.
    function failedGate(error: unknown, provider: string): ModelLoadGate {
        const gate = new ModelLoadGate({ setWaiting: () => {} });
        gate.fail(error, provider, again, gate.begin());
        return gate;
    }

    async function menuTitles(lastError: string, gate: ModelLoadGate | null): Promise<string[]> {
        const { config, statusBarItem, modelError$ } = createConfig();
        if (gate) {
            config.canRetryLoad = () => gate.offersRetry();
        }
        new StatusBarView(config);
        modelError$.next(lastError);
        const handler = statusBarItem.addEventListener.mock.calls[0][1] as (
            evt: MouseEvent
        ) => void;
        handler({} as MouseEvent);
        await vi.waitFor(() => expect(capturedTitles).toContain("Settings"));
        return [...capturedTitles];
    }

    const GEMINI = "couldn't reach the Gemini server. Check your internet connection.";
    const TYPED =
        "couldn't reach the server at http://127.0.0.1:1234/v1. Check the server URL and that the server is running.";

    it.each([
        ["Gemini, host name not resolved", GEMINI, "gemini", "net::ERR_NAME_NOT_RESOLVED"],
        ["a server at a typed address, refused", TYPED, "openai", "net::ERR_CONNECTION_REFUSED"],
    ])("%s: the error and Retry", async (_name, lastError, provider, raw) => {
        const titles = await menuTitles(lastError, failedGate(new Error(raw), provider));

        expect(titles).toContain(`⚠ ${lastError}`);
        expect(titles).toContain("Retry");
    });

    it("a failed built-in download: Retry", async () => {
        const gate = failedGate(new TypeError("Failed to fetch"), "builtin");

        expect(await menuTitles("Network error", gate)).toContain("Retry");
    });

    // The server is what the user repairs, and the sentence no longer names Ollama.
    it.each([
        ["404", "the model or API address wasn't found. Check the model name and server URL in settings."],
        ["501", "HTTP 501. Check the model in Settings."],
    ])("an Ollama server that answered the load with HTTP %s: Retry", async (status, lastError) => {
        const gate = failedGate(new Error(`Failed to generate embedding: HTTP ${status}. x`), "ollama");

        expect(await menuTitles(lastError, gate)).toContain("Retry");
        // Opening a note does not load again: the server refused.
        expect(gate.canRetry()).toBe(false);

        gate.begin();
        expect(gate.offersRetry()).toBe(false);
    });

    it.each([
        ["429", "gemini", true, false],
        ["503", "gemini", true, true],
        ["500", "openai", true, true],
        ["501", "openai", false, false],
        ["408", "openai", true, true],
        ["400", "gemini", false, false],
        ["403", "openai", false, false],
        ["404", "openai", false, false],
    ])("a server that answered the load with %s (%s): Retry %s, loaded again on note open %s", async (status, provider, offered, reloads) => {
        const gate = failedGate(new Error(`Failed to generate embedding: ${status}. {}`), provider);

        expect((await menuTitles("the load failed", gate)).includes("Retry")).toBe(offered);
        expect(gate.canRetry()).toBe(reloads);
    });

    it("a server that gave no answer in time: Retry", async () => {
        const gate = failedGate(new ProviderRequestTimeoutError("http://x/v1", 300_000), "openai");

        expect(await menuTitles("the load failed", gate)).toContain("Retry");
    });

    it("a failure the gate does not try again (a refused key): no Retry", async () => {
        const lastError = "authentication failed (401). Check your API key.";
        const titles = await menuTitles(lastError, failedGate(new Error("401 Unauthorized"), "openai"));

        expect(titles).toContain(`⚠ ${lastError}`);
        expect(titles).not.toContain("Retry");
    });

    it("once the next load has begun the gate holds nothing to retry", () => {
        const gate = failedGate(new Error("net::ERR_CONNECTION_REFUSED"), "openai");
        expect(gate.canRetry()).toBe(true);

        gate.begin();

        expect(gate.canRetry()).toBe(false);
    });

    it("an Ollama error keeps Retry with no gate answer", async () => {
        const lastError = "Cannot connect to Ollama server - check if Ollama is running";

        expect(await menuTitles(lastError, null)).toContain("Retry");
    });

    it("Retry runs the load the plugin wired", async () => {
        const { config, statusBarItem, modelError$ } = createConfig();
        config.canRetryLoad = () => true;
        new StatusBarView(config);
        modelError$.next(GEMINI);
        (statusBarItem.addEventListener.mock.calls[0][1] as (evt: MouseEvent) => void)({} as MouseEvent);
        await vi.waitFor(() => expect(capturedActions.has("Retry")).toBe(true));

        capturedActions.get("Retry")?.();

        expect(config.onRetry).toHaveBeenCalledTimes(1);
    });
});
