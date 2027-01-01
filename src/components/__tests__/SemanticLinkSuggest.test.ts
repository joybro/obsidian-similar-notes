import { describe, it, expect, vi, afterEach } from "vitest";

const notices = vi.hoisted(() => [] as string[]);

const frontmatterParts = await vi.hoisted(async () => {
    const { getFrontMatterInfo, parseYaml } = await import("@/__mocks__/obsidian");
    return { getFrontMatterInfo, parseYaml };
});

vi.mock("obsidian", () => ({
    ...frontmatterParts,
    Platform: { isMobileApp: false },
    Notice: class {
        constructor(message: string) {
            notices.push(message);
        }
    },
    EditorSuggest: class {
        app: unknown;
        context: unknown = null;
        constructor(app: unknown) {
            this.app = app;
        }
    },
    // Minimal trailing-debounce mock: each call resets the timer and only the
    // last invocation's args run, mirroring Obsidian's debounce(fn, ms, true).
    debounce: (fn: (...args: never[]) => void, timeout: number) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastArgs: never[];
        const debounced = (...args: never[]) => {
            lastArgs = args;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => fn(...lastArgs), timeout);
        };
        debounced.cancel = () => {
            if (timer) clearTimeout(timer);
        };
        debounced.run = () => undefined;
        return debounced;
    },
    TFile: class TFile {
        path: string;
        basename: string;
        constructor(path = "") {
            this.path = path;
            this.basename = path.replace(/\.md$/, "");
        }
    },
}));

import { TFile } from "obsidian";
import { deviceStorage } from "@/__mocks__/deviceStorage";
import { SettingsService } from "@/application/SettingsService";
import { SimilarNote } from "@/domain/model/SimilarNote";
import { TextSearchService } from "@/domain/service/TextSearchService";
import { noteExclusionCheck } from "@/utils/noteExclusion";
import {
    SemanticLinkSuggest,
    DEBOUNCE_MS,
    MIN_SEARCH_LENGTH,
} from "../SemanticLinkSuggest";

function makeNote(title: string): SimilarNote {
    return new SimilarNote(title, `${title}.md`, 0.9, "", title);
}

function makeSuggest(opts: {
    trigger?: string;
    service?: unknown;
    app?: unknown;
    settings?: object;
    isExcluded?: (path: string) => boolean;
} = {}) {
    const settingsService = {
        get: () => ({ semanticLinkTrigger: opts.trigger ?? ";;", modelProvider: "builtin", ...opts.settings }),
    };
    return new SemanticLinkSuggest(
        (opts.app ?? {}) as never,
        (opts.service ?? {}) as never,
        settingsService as never,
        opts.isExcluded ?? (() => false)
    );
}

afterEach(() => {
    vi.useRealTimers();
    notices.length = 0;
});

describe("SemanticLinkSuggest.onTrigger (spec item 1)", () => {
    it("triggers on the configured prefix and returns the query + range", () => {
        const suggest = makeSuggest({ trigger: ";;" });
        const editor = { getLine: () => ";;frank" };
        const info = suggest.onTrigger({ line: 2, ch: 7 }, editor as never, null);
        expect(info).toEqual({
            start: { line: 2, ch: 0 },
            end: { line: 2, ch: 7 },
            query: "frank",
        });
    });

    it("does not open inside a fenced code block", () => {
        const suggest = makeSuggest({ trigger: ";;" });
        const lines = ["Some prose", "```c", "for (;;) {", "```", "after ;;loop"];
        const editor = { getLine: (line: number) => lines[line] };
        expect(suggest.onTrigger({ line: 2, ch: 10 }, editor as never, null)).toBeNull();
        expect(suggest.onTrigger({ line: 4, ch: 12 }, editor as never, null)).toEqual({
            start: { line: 4, ch: 6 },
            end: { line: 4, ch: 12 },
            query: "loop",
        });
    });

    it("returns null when the trigger is disabled (empty)", () => {
        const suggest = makeSuggest({ trigger: "" });
        const editor = { getLine: () => "anything" };
        expect(
            suggest.onTrigger({ line: 0, ch: 8 }, editor as never, null)
        ).toBeNull();
    });
});

describe("in an excluded note (frontmatter-exclusion spec §2.1)", () => {
    const PLAIN = "Work was hard;; then I told Kim";
    const PRIVATE = `---\nprivate: true\n---\n${PLAIN}`;
    const cursor = { line: 0, ch: PLAIN.length };
    const editorOf = (text: string) => ({ getLine: () => PLAIN, getValue: () => text }) as never;
    const fileAt = (path: string) => Object.assign(new TFile(), { path });

    it.each<[string, string, string | null, string, string[] | undefined, boolean]>([
        ["excluded by path or cached properties", "openai", "Diary/a.md", PLAIN, ["private"], false],
        ["the same with Gemini", "gemini", "Diary/a.md", PLAIN, ["private"], false],
        ["a property just typed, not in the cache yet", "openai", "a.md", PRIVATE, ["private"], false],
        ["the same with no file known", "openai", null, PRIVATE, ["private"], false],
        ["not excluded", "openai", "a.md", PLAIN, ["private"], true],
        ["a property without a rule", "openai", "a.md", PRIVATE, [], true],
        ["settings from before the rules existed", "openai", "a.md", PRIVATE, undefined, true],
        ["a local model", "builtin", "Diary/a.md", PRIVATE, ["private"], true],
        ["Ollama", "ollama", "Diary/a.md", PRIVATE, ["private"], true],
    ])("%s", (_name, modelProvider, path, text, excludeFrontmatterRules, opens) => {
        const suggest = makeSuggest({
            settings: { modelProvider, excludeFrontmatterRules },
            isExcluded: (p) => p.startsWith("Diary/"),
        });
        const info = suggest.onTrigger(cursor, editorOf(text), path === null ? null : fileAt(path));
        expect(info !== null).toBe(opens);
    });

    // The query is the rest of the note's own line, which a content pattern may hide.
    const noRules = { excludeFolderPatterns: [], excludeFrontmatterRules: [] };
    const LINE = "secret: I;;told Kim";
    it.each<[string, string, string, object, boolean]>([
        ["on a line a content pattern hides", "openai", LINE, { excludeRegexPatterns: ["secret:.*"] }, false],
        ["where the pattern hides only the end of the query", "openai", LINE, { excludeRegexPatterns: ["Kim"] }, false],
        ["on a line it leaves", "openai", LINE, { excludeRegexPatterns: ["diary:.*"] }, true],
        ["where it hides only what comes before the trigger", "openai", LINE, { excludeRegexPatterns: ["secret: "] }, true],
        ["with a local model", "builtin", LINE, { excludeRegexPatterns: ["secret:.*"] }, true],
        ["while that pattern is being changed", "openai", LINE,
            { excludeRegexPatterns: ["sec"], rulesBeforeTyping: { ...noRules, excludeRegexPatterns: ["secret:.*"] } }, false],
        ["while the property rule is being changed", "openai", `---\nprivate: true\n---\n${LINE}`,
            { excludeFrontmatterRules: ["priv"], rulesBeforeTyping: { excludeFolderPatterns: [], excludeFrontmatterRules: ["private"], excludeRegexPatterns: [] } }, false],
    ])("%s", (_name, modelProvider, text, rules, opens) => {
        const suggest = makeSuggest({ settings: { modelProvider, ...rules } });
        const lines = text.split("\n");
        const end = { line: lines.length - 1, ch: LINE.length };
        const editor = { getLine: (n: number) => lines[n], getValue: () => text, posToOffset: () => text.length };
        expect(suggest.onTrigger(end, editor as never, fileAt("a.md")) !== null).toBe(opens);
    });

    it("drops a search still waiting when the note becomes excluded", async () => {
        vi.useFakeTimers();
        const service = { findSimilarNotesFromText: vi.fn(async () => ({ similarNotes: [] })) };
        let excluded = false;
        const suggest = makeSuggest({ service, settings: { modelProvider: "openai" }, isExcluded: () => excluded });
        const info = suggest.onTrigger(cursor, editorOf(PLAIN), fileAt("a.md"));
        void suggest.getSuggestions({ ...info, file: fileAt("a.md") } as never);
        excluded = true;
        expect(suggest.onTrigger(cursor, editorOf(PLAIN), fileAt("a.md"))).toBeNull();
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10);
        expect(service.findSimilarNotesFromText).not.toHaveBeenCalled();
    });

    it.each(["typing", "model load"])("does not search when a rule from another device arrives during the %s wait", async (wait) => {
        vi.useFakeTimers();
        const app = { ...deviceStorage(), vault: { getFileByPath: () => null } };
        const loadData = vi.fn().mockResolvedValue({ modelProvider: "openai", excludeFolderPatterns: [] });
        const settings = new SettingsService({ app, loadData } as never);
        await settings.load();
        const embedText = vi.fn().mockResolvedValue([1]);
        const search = new TextSearchService(
            { findSimilarChunks: vi.fn().mockResolvedValue([]) } as never,
            { countTokens: vi.fn().mockResolvedValue(3), getMaxTokens: () => 100, embedText } as never,
        );
        const modelLoad = Promise.withResolvers<void>();
        const waitForModel = vi.fn(() => modelLoad.promise);
        search.setModelGuard(waitForModel);
        const suggest = new SemanticLinkSuggest(app as never, search, settings, noteExclusionCheck(app as never, settings));
        const file = fileAt("Diary/a.md");
        const editor = editorOf(PLAIN);
        const query = PLAIN.split(";;")[1];
        const requestSuggestions = () => {
            const info = suggest.onTrigger(cursor, editor, file);
            expect(info?.query).toBe(query);
            return suggest.getSuggestions({ ...info, editor, file } as never);
        };

        const pending = requestSuggestions();
        if (wait === "model load") {
            await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
            expect(waitForModel).toHaveBeenCalledOnce();
        }
        loadData.mockResolvedValue({ modelProvider: "openai", excludeFolderPatterns: ["Diary/"] });
        await settings.readChangesFromElsewhere();
        expect(settings.get().excludeFolderPatterns).toEqual(["Diary/"]);
        modelLoad.resolve();
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        expect(embedText).not.toHaveBeenCalled();
        expect(waitForModel).toHaveBeenCalledTimes(wait === "typing" ? 0 : 1);
        expect(await pending).toEqual([]);

        loadData.mockResolvedValue({ modelProvider: "openai", excludeFolderPatterns: [] });
        await settings.readChangesFromElsewhere();
        const retry = requestSuggestions();
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        await retry;
        expect(embedText).toHaveBeenCalledExactlyOnceWith(query);
    });
});

describe("SemanticLinkSuggest.getSuggestions (spec item 2)", () => {
    it("returns [] without searching below the minimum query length", async () => {
        const service = { findSimilarNotesFromText: vi.fn() };
        const suggest = makeSuggest({ service });
        const short = "a".repeat(MIN_SEARCH_LENGTH - 1);
        expect(await suggest.getSuggestions({ query: short } as never)).toEqual([]);
        expect(service.findSimilarNotesFromText).not.toHaveBeenCalled();
    });

    it("debounces then resolves with the service's similarNotes for a valid query", async () => {
        vi.useFakeTimers();
        const notes = [makeNote("Frankenstein")];
        const service = {
            findSimilarNotesFromText: vi.fn(async () => ({
                similarNotes: notes,
                tokenCount: 0,
                maxTokens: 0,
                isOverLimit: false,
            })),
        };
        const suggest = makeSuggest({ service });
        const p = suggest.getSuggestions({ query: "frank" } as never);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        expect(await p).toEqual(notes);
        expect(service.findSimilarNotesFromText).toHaveBeenCalledWith("frank", undefined, expect.any(Function));
    });

    it("leaves out the note being edited (a link to itself is never wanted)", async () => {
        vi.useFakeTimers();
        const service = {
            findSimilarNotesFromText: vi.fn(async () => ({
                similarNotes: [makeNote("Rome"), makeNote("Fall of Rome"), makeNote("Byzantium")],
                tokenCount: 0,
                maxTokens: 0,
                isOverLimit: false,
            })),
        };
        const suggest = makeSuggest({ service });
        const p = suggest.getSuggestions({
            query: "eastern capital",
            file: { path: "Fall of Rome.md" },
        } as never);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        expect((await p).map((n) => n.title)).toEqual(["Rome", "Byzantium"]);
    });

    it("cancels the superseded search and only runs the latest query", async () => {
        vi.useFakeTimers();
        const service = {
            findSimilarNotesFromText: vi.fn(async (q: string) => ({
                similarNotes: [makeNote(q)],
                tokenCount: 0,
                maxTokens: 0,
                isOverLimit: false,
            })),
        };
        const suggest = makeSuggest({ service });
        // The superseded call's promise is intentionally never resolved.
        void suggest.getSuggestions({ query: "frank" } as never);
        const latest = suggest.getSuggestions({ query: "franke" } as never);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

        expect((await latest).map((n) => n.title)).toEqual(["franke"]);
        expect(service.findSimilarNotesFromText).toHaveBeenCalledTimes(1);
        expect(service.findSimilarNotesFromText).toHaveBeenCalledWith("franke", undefined, expect.any(Function));
    });
});

describe("SemanticLinkSuggest.selectSuggestion (spec item: insert)", () => {
    it("replaces the trigger range with the resolved link + trailing space", () => {
        const replaceRange = vi.fn();
        const setCursor = vi.fn();
        const app = {
            vault: {
                getAbstractFileByPath: (p: string) => new TFile(p),
            },
            fileManager: { generateMarkdownLink: () => "[[Frankenstein]]" },
        };
        const suggest = makeSuggest({ app });
        suggest.context = {
            editor: { replaceRange, setCursor },
            start: { line: 0, ch: 0 },
            end: { line: 0, ch: 7 },
            file: { path: "src.md" },
            query: "frank",
        } as never;

        suggest.selectSuggestion(
            new SimilarNote("Frankenstein", "Frankenstein.md", 0.9, "", ""),
            {} as never
        );

        expect(replaceRange).toHaveBeenCalledWith(
            "[[Frankenstein]] ",
            { line: 0, ch: 0 },
            { line: 0, ch: 7 }
        );
    });
});

describe("SemanticLinkSuggest hover popover stacking (issue #55 follow-up)", () => {
    it("tags popovers it owns so CSS can lift them above the suggestion popup", () => {
        const suggest = makeSuggest();
        const hoverEl = document.createElement("div");
        const popover = { hoverEl } as never;

        suggest.hoverPopover = popover;

        expect(suggest.hoverPopover).toBe(popover);
        expect(hoverEl.classList.contains("similar-notes-suggest-popover")).toBe(
            true
        );
    });

    it("accepts null without throwing (popover dismissed)", () => {
        const suggest = makeSuggest();
        suggest.hoverPopover = null;
        expect(suggest.hoverPopover).toBeNull();
    });
});

describe("SemanticLinkSuggest.renderSuggestion hover preview (issue #55)", () => {
    it("emits hover-link for Page Preview when a suggestion is hovered", () => {
        const trigger = vi.fn();
        const app = { workspace: { trigger } };
        const suggest = makeSuggest({ app });
        suggest.context = { file: { path: "src.md" } } as never;

        const el = document.createElement("div");
        // renderSuggestion relies on Obsidian's DOM helpers; stub the two used.
        (el as never as { addClass: () => void }).addClass = vi.fn();
        (el as never as { createDiv: () => unknown }).createDiv = () => {
            const child = document.createElement("div");
            (child as never as { createDiv: () => unknown }).createDiv =
                () => document.createElement("div");
            (child as never as { createSpan: () => unknown }).createSpan =
                () => document.createElement("span");
            return child;
        };

        suggest.renderSuggestion(makeNote("Frankenstein"), el);
        const event = new MouseEvent("mouseover");
        el.dispatchEvent(event);

        expect(trigger).toHaveBeenCalledWith("hover-link", {
            event,
            source: "similar-notes",
            hoverParent: suggest,
            targetEl: el,
            linktext: "Frankenstein.md",
            sourcePath: "src.md",
        });
    });
});

describe("SemanticLinkSuggest search failure", () => {
    function ctx(query: string, line = 0, ch = 0, path = "Draft.md") {
        return { query, start: { line, ch }, file: { path } } as never;
    }

    async function search(suggest: SemanticLinkSuggest, context: never) {
        const p = suggest.getSuggestions(context);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        return p;
    }

    const ok = async () => ({
        similarNotes: [makeNote("Rome")],
        tokenCount: 0,
        maxTokens: 0,
        isOverLimit: false,
    });

    it("says the search failed instead of silently returning nothing", async () => {
        vi.useFakeTimers();
        const service = {
            findSimilarNotesFromText: vi.fn(async () => {
                throw new Error("Failed to generate embeddings: HTTP 401 Unauthorized");
            }),
        };
        const suggest = makeSuggest({ service });
        expect(await search(suggest, ctx("rome"))).toEqual([]);
        expect(notices).toEqual([
            "Similar Notes: search failed: the provider couldn't authenticate the request. Check your API key in settings.",
        ]);
    });

    it("uses the general sentence when the cause is unknown, never the raw error", async () => {
        vi.useFakeTimers();
        const service = {
            findSimilarNotesFromText: vi.fn(async () => {
                throw new Error("weird internal thing");
            }),
        };
        const suggest = makeSuggest({ service });
        await search(suggest, ctx("rome"));
        expect(notices).toEqual([
            "Similar Notes: search failed. Check your model settings and try again.",
        ]);
    });

    it("shows the Notice once while the same trigger is being typed", async () => {
        vi.useFakeTimers();
        const service = {
            findSimilarNotesFromText: vi.fn(async () => {
                throw new Error("net::ERR_CONNECTION_REFUSED");
            }),
        };
        const suggest = makeSuggest({ service });
        await search(suggest, ctx("ro"));
        await search(suggest, ctx("rom"));
        await search(suggest, ctx("rome"));
        expect(service.findSimilarNotesFromText).toHaveBeenCalledTimes(3);
        expect(notices).toHaveLength(1);
    });

    it("shows it again for a new trigger or after a search succeeds", async () => {
        vi.useFakeTimers();
        const fail = async () => {
            throw new Error("net::ERR_CONNECTION_REFUSED");
        };
        const service = { findSimilarNotesFromText: vi.fn(fail) };
        const suggest = makeSuggest({ service });
        await search(suggest, ctx("rome", 0, 0));
        // A new `;;` on another line is a new trigger.
        await search(suggest, ctx("rome", 3, 4));
        expect(notices).toHaveLength(2);

        service.findSimilarNotesFromText.mockImplementationOnce(ok as never);
        expect(await search(suggest, ctx("rome", 3, 4))).toHaveLength(1);
        await search(suggest, ctx("romes", 3, 4));
        expect(notices).toHaveLength(3);
    });

    it("shows it again when the same `;;` is erased and typed again at the same place", async () => {
        vi.useFakeTimers();
        const fail = async () => {
            throw new Error("net::ERR_CONNECTION_REFUSED");
        };
        const service = { findSimilarNotesFromText: vi.fn(fail) };
        const suggest = makeSuggest({ service });
        await search(suggest, ctx("rome", 2, 0));
        expect(notices).toHaveLength(1);

        // The whole `;;rome` is erased: Obsidian asks onTrigger, which finds no trigger.
        expect(suggest.onTrigger({ line: 2, ch: 0 }, { getLine: () => "" } as never, null)).toBeNull();
        await search(suggest, ctx("rome", 2, 0));
        expect(notices).toHaveLength(2);

        // Only the query is erased below the minimum length, then typed again.
        expect(await search(suggest, ctx("r".slice(0, MIN_SEARCH_LENGTH - 1), 2, 0))).toEqual([]);
        await search(suggest, ctx("rome", 2, 0));
        expect(notices).toHaveLength(3);
    });

    it("drops a pending search once the query is erased below the minimum length", async () => {
        vi.useFakeTimers();
        const fail = async () => {
            throw new Error("net::ERR_CONNECTION_REFUSED");
        };
        const service = { findSimilarNotesFromText: vi.fn(fail) };
        const suggest = makeSuggest({ service });
        void suggest.getSuggestions(ctx("rom", 2, 0));
        await suggest.getSuggestions(ctx("".padEnd(MIN_SEARCH_LENGTH - 1, "r"), 2, 0));
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        expect(service.findSimilarNotesFromText).not.toHaveBeenCalled();
        expect(notices).toEqual([]);
    });

    it("shows no Notice when the search succeeds", async () => {
        vi.useFakeTimers();
        const service = { findSimilarNotesFromText: vi.fn(ok) };
        const suggest = makeSuggest({ service });
        await search(suggest, ctx("rome"));
        expect(notices).toEqual([]);
    });
});

// Obsidian shows whatever a getSuggestions promise resolves with, whenever it
// resolves, so an outdated search must never settle its promise.
describe("SemanticLinkSuggest overlapping searches", () => {
    function setup() {
        vi.useFakeTimers();
        const answers = new Map<string, { ok: () => void; fail: () => void }>();
        const service = {
            findSimilarNotesFromText: vi.fn(
                (q: string) =>
                    new Promise((resolve, reject) => {
                        answers.set(q, {
                            ok: () => resolve({ similarNotes: [makeNote(q)] }),
                            fail: () => reject(new Error("net::ERR_CONNECTION_REFUSED")),
                        });
                    })
            ),
        };
        const suggest = makeSuggest({ service });
        const shown: string[][] = [];
        const type = async (query: string) => {
            void suggest
                .getSuggestions({ query, start: { line: 0, ch: 0 }, file: { path: "Draft.md" } } as never)
                .then((notes) => shown.push(notes.map((n) => n.title)));
            await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        };
        const answer = async (query: string, how: "ok" | "fail") => {
            answers.get(query)?.[how]();
            await vi.advanceTimersByTimeAsync(0);
        };
        return { suggest, shown, type, answer };
    }

    it("keeps the newer query's suggestions when the older search answers last", async () => {
        const { shown, type, answer } = setup();
        await type("rom");
        await type("roman law");
        await answer("roman law", "ok");
        await answer("rom", "ok");
        expect(shown).toEqual([["roman law"]]);
    });

    it("ignores an older search that fails after the newer one succeeded", async () => {
        const { shown, type, answer } = setup();
        await type("rom");
        await type("roman law");
        await answer("roman law", "ok");
        await answer("rom", "fail");
        expect(shown).toEqual([["roman law"]]);
        expect(notices).toEqual([]);
    });

    it("drops a running search once the query is erased", async () => {
        const { shown, type, answer } = setup();
        await type("rom");
        await type("");
        await answer("rom", "ok");
        expect(shown).toEqual([[]]);
    });
});
