import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApiState } from "obsidian";
import { BehaviorSubject } from "rxjs";
import type { SettingsService } from "@/application/SettingsService";
import type MainPlugin from "../../main";
import { SimilarNotesSettingTab } from "../SimilarNotesSettingTab";

// Indexing-status spec §4.6: the two settings that indexed notes do not follow
// ask for a reindex only after a change, and stop once the index is emptied.

const FRONTMATTER = "Include frontmatter in indexing and search";
const PATTERNS = "Content patterns";

function openTab(indexedNotes: number) {
    const settings: Record<string, unknown> = {
        modelProvider: "ollama",
        ollamaUrl: "http://localhost:11434",
        ollamaModel: "nomic-embed-text",
        includeFrontmatter: false,
        excludeFolderPatterns: [],
        excludeRegexPatterns: ["draft"],
        excludeFrontmatterRules: [],
        regexpTestInputText: "",
        minSimilarityThreshold: 0,
        indexingDelaySeconds: 1,
        noteDisplayMode: "smart",
        semanticLinkTrigger: ";;",
    };
    const settingsService = {
        get: () => settings,
        update: vi.fn(async (patch: object) => void Object.assign(settings, patch)),
        getNewSettingsObservable: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
    } as unknown as SettingsService;
    const count$ = new BehaviorSubject(indexedNotes);
    const plugin = {
        app: {
            vault: { getMarkdownFiles: () => [], getFileByPath: () => null },
            metadataCache: { getFileCache: () => null },
        },
        manifest: { version: "0.0.0-test" },
        settleTypedRules: vi.fn(),
        // As the real one: the store is emptied, then the notes come back.
        reindexNotes: vi.fn(async () => {
            count$.next(0);
            count$.next(1);
        }),
    };
    const tab = new SimilarNotesSettingTab(plugin as unknown as MainPlugin, settingsService);
    tab.setMTimeStore({
        getIndexedNoteCount$: () => count$,
        getCurrentIndexedNoteCount: () => count$.getValue(),
        getAllPaths: () => [],
    } as never);
    document.body.appendChild(tab.containerEl);
    tab.display();

    const row = (name: string) =>
        Array.from(tab.containerEl.querySelectorAll<HTMLElement>(".setting-item")).find(
            (el) => el.querySelector(".setting-item-name")?.textContent === name
        )!;
    const hints = (name: string) => Array.from(row(name).querySelectorAll(".similar-notes-reindex-hint"));
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const field = () => row(PATTERNS).querySelector("textarea")!;
    return {
        tab, plugin, count$, settings, hints,
        text: () => tab.containerEl.textContent ?? "",
        toggle: async () => {
            const control = row(FRONTMATTER).querySelector<HTMLElement>("input[type=checkbox], .checkbox-container")!;
            control.click();
            await flush();
        },
        type: async (value: string) => {
            field().focus();
            field().value = value;
            field().dispatchEvent(new Event("input", { bubbles: true }));
            await flush();
        },
        leave: () => field().blur(),
        button: () => hints(PATTERNS)[0]?.querySelector("button"),
    };
}

describe("settings that need a reindex", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mockApiState.version = "1.12.0";
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    it("say nothing about it before a change", () => {
        const t = openTab(3);
        expect(t.text()).not.toContain("Use Reindex");
    });

    it("Include frontmatter: the line comes with the change and goes when it is taken back", async () => {
        const t = openTab(3);
        await t.toggle();
        expect(t.settings.includeFrontmatter).toBe(true);
        expect(t.hints(FRONTMATTER).map((el) => el.textContent)).toEqual([
            "Applies to notes you edit from now on. Use Reindex to apply it to all notes.",
        ]);
        expect(t.hints(PATTERNS)).toHaveLength(0);
        await t.toggle();
        expect(t.hints(FRONTMATTER)).toHaveLength(0);
    });

    it("Content patterns: the line waits until the field is left, once", async () => {
        const t = openTab(3);
        await t.type("draft|x");
        expect(t.hints(PATTERNS)).toHaveLength(0);
        t.leave();
        expect(t.hints(PATTERNS)).toHaveLength(1);
        await t.type("draft|xy");
        t.leave();
        expect(t.hints(PATTERNS)).toHaveLength(1);
        await t.type("draft");
        t.leave();
        expect(t.hints(PATTERNS)).toHaveLength(0);
    });

    it("its Reindex button reindexes, and both lines go", async () => {
        const t = openTab(3);
        await t.toggle();
        await t.type("other");
        t.leave();
        t.button()!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(t.plugin.reindexNotes).toHaveBeenCalledTimes(1);
        expect(t.hints(FRONTMATTER)).toHaveLength(0);
        expect(t.hints(PATTERNS)).toHaveLength(0);
        // The new values are the ones the index has now.
        await t.toggle();
        expect(t.hints(FRONTMATTER)).toHaveLength(1);
    });

    it("the line is still there when the tab is opened again, and goes with a reindex while it is closed", async () => {
        const t = openTab(3);
        await t.toggle();
        t.tab.display();
        expect(t.hints(FRONTMATTER)).toHaveLength(1);
        t.count$.next(0);
        t.count$.next(3);
        t.tab.display();
        expect(t.hints(FRONTMATTER)).toHaveLength(0);
    });

    it("the line stays while single notes are indexed", async () => {
        const t = openTab(3);
        await t.toggle();
        t.count$.next(4);
        expect(t.hints(FRONTMATTER)).toHaveLength(1);
        t.tab.display();
        expect(t.hints(FRONTMATTER)).toHaveLength(1);
    });

    it("nothing indexed yet: nothing to reindex", async () => {
        const t = openTab(0);
        await t.toggle();
        await t.type("other");
        t.leave();
        expect(t.text()).not.toContain("Use Reindex");
    });

    it("dispose stops following the index", () => {
        const t = openTab(3);
        t.tab.dispose();
        expect(t.count$.observed).toBe(false);
    });
});
