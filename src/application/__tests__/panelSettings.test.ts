import { act } from "react";
import { MarkdownView, TFile } from "obsidian";
import type { App, Vault, WorkspaceLeaf } from "obsidian";
import { Subject } from "rxjs";
import { describe, expect, onTestFinished, test } from "vitest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import { NoteBottomViewManager } from "../NoteBottomViewManager";
import type { SettingsService, SimilarNotesSettings } from "../SettingsService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";
import { FakeVault } from "./fixtures/fakeVault";

const LEFT = ["a1.md", "a2.md", "a3.md", "a4.md"], RIGHT = ["b1.md", "b2.md", "b3.md", "b4.md"];
const LISTS: Record<string, string[]> = { "left.md": LEFT, "right.md": RIGHT, "third.md": ["c1.md"] };

/** Two panes, the right one active, both searched unless `searched` is false for the left one. */
async function panes({ leftSearched = true } = {}) {
    const vault = new FakeVault();
    for (const [path, list] of Object.entries(LISTS)) [path, ...list].forEach((p) => vault.add(p));
    let settings = {
        modelProvider: "builtin", noteDisplayMode: "title", sidebarResultCount: 2, bottomResultCount: 2,
        minSimilarityThreshold: 0, excludeRegexPatterns: [], excludeFolderPatterns: [], excludeFrontmatterRules: [],
        showLinkButton: false, showSourceChunk: false, titleProperty: "",
    } as unknown as SimilarNotesSettings;
    const changes$ = new Subject<Partial<SimilarNotesSettings>>();
    const searches: string[] = [];
    const held: (() => void)[] = [];
    let status = "ok", hold = false;
    const coordinator = new SimilarNoteCoordinator(
        vault as unknown as Vault,
        {
            findByFile: async (file: TFile) => ({ path: file.path, title: file.basename, content: "text", links: [] }),
            onLinksResolved: () => () => {},
        } as unknown as NoteRepository,
        {
            findSimilarNotesWithStatus: async ({ path }: { path: string }, limit: number) => {
                searches.push(path);
                const found = LISTS[path].slice(0, limit);
                const answer = status;
                if (hold) await new Promise<void>((resolve) => held.push(resolve));
                const notes = found.map((p, i) => new SimilarNote(new TFile(p).basename, p, 0.9 - i / 10, "body", "my text", false));
                return { notes: answer === "ok" ? notes : [], status: answer };
            },
        } as unknown as SimilarNoteFinder,
        { get: () => settings, getNewSettingsObservable: () => changes$ } as unknown as SettingsService,
        (path) => settings.excludeFolderPatterns.includes(path) || settings.excludeFrontmatterRules.includes(path),
        (file, fallback) => (settings.titleProperty ? `${settings.titleProperty} of ${file.basename}` : fallback)
    );
    let active: TFile | null = null;
    const leaves = ["left.md", "right.md"].map((path) => {
        const view = new MarkdownView();
        view.file = vault.getFileByPath(path)!;
        view.leaf = { view } as unknown as WorkspaceLeaf;
        view.containerEl.appendChild(document.createElement("div")).className = "embedded-backlinks";
        return view.leaf;
    });
    const viewOf = (pane: number) => leaves[pane].view as MarkdownView;
    const workspace = { getLeavesOfType: () => leaves, getActiveFile: () => active };
    const app = { workspace, vault: { getName: () => "vault" } } as unknown as App;
    const manager = new NoteBottomViewManager(app, coordinator, true, new Subject<boolean>());
    // Rows animate on timers: a panel left mounted fires them after the test environment is gone.
    onTestFinished(() => act(async () => manager.onUnload()));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    for (const pane of [0, 1]) {
        await act(async () => {
            await manager.onActiveLeafChange(leaves[pane]);
            if (pane === 0 && !leftSearched) return;
            active = viewOf(pane).file;
            await coordinator.onFileOpen(active);
            await settle();
        });
    }
    searches.length = 0;
    const el = (pane: number) => viewOf(pane).containerEl;
    return {
        searches, coordinator, manager,
        set: (changed: Partial<SimilarNotesSettings>) => act(async () => {
            settings = { ...settings, ...changed };
            changes$.next(changed);
            await settle();
        }),
        failSearches: () => { status = "embedding-failed"; },
        holdSearches: () => { hold = true; },
        /** Lets the held search at `index` answer. */
        release: (index: number) => act(async () => { held[index](); await settle(); }),
        reopenRight: () => act(async () => { await coordinator.onFileOpen(active); await settle(); }),
        openInLeft: (path: string) => act(async () => {
            viewOf(0).file = vault.getFileByPath(path)!;
            await manager.onLayoutChange();
            await settle();
        }),
        rows: (pane: number) => [...el(pane).querySelectorAll(".search-result .tree-item-inner")].map((row) => row.textContent),
        count: (pane: number, selector: string) => el(pane).querySelectorAll(selector).length,
        line: (pane: number) => el(pane).querySelector(".search-empty-state")?.textContent ?? null,
        expandFirst: (pane: number) => act(async () => {
            el(pane).querySelector(".collapse-icon.is-collapsed")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await settle();
        }),
        text: (pane: number) => el(pane).textContent,
    };
}

describe("a settings change shows in the panel of every pane", () => {
    test("a raised result count brings more results", async () => {
        const t = await panes();
        await t.set({ bottomResultCount: 3 });
        expect(t.rows(1)).toEqual(["b1", "b2", "b3"]);
        expect(t.rows(0)).toEqual(["a1", "a2", "a3"]);
    });

    test("a raised sidebar count reaches the sidebar's model", async () => {
        const t = await panes();
        let found = 0;
        t.coordinator.getNoteBottomViewModelObservable().subscribe((model) => (found = model.similarNoteEntries.length));
        await t.set({ sidebarResultCount: 4 });
        expect(found).toBe(4);
    });

    test.each<[string, Partial<SimilarNotesSettings>, string[], string[]]>([
        ["minimum similarity", { minSimilarityThreshold: 0.85 }, ["a1"], ["b1"]],
        ["title property", { titleProperty: "name" }, ["name of a1", "name of a2"], ["name of b1", "name of b2"]],
        ["display mode", { noteDisplayMode: "path" }, ["a1.md", "a2.md"], ["b1.md", "b2.md"]],
        ["path patterns", { excludeFolderPatterns: ["a1.md", "b2.md"] }, ["a2"], ["b1"]],
        ["frontmatter rules", { excludeFrontmatterRules: ["a2.md", "b1.md"] }, ["a1"], ["b2"]],
    ])("%s, without a search", async (_name, changed, left, right) => {
        const t = await panes();
        await t.set(changed);
        expect(t.rows(0)).toEqual(left);
        expect(t.rows(1)).toEqual(right);
        expect(t.searches).toEqual([]);
    });

    test("a note no longer excluded comes back without a search", async () => {
        const t = await panes();
        await t.set({ excludeFolderPatterns: ["a1.md", "b1.md"] });
        await t.set({ excludeFolderPatterns: [] });
        expect(t.rows(0)).toEqual(["a1", "a2"]);
        expect(t.rows(1)).toEqual(["b1", "b2"]);
        expect(t.searches).toEqual([]);
    });

    test("the empty line names the new minimum similarity", async () => {
        const t = await panes();
        await t.set({ minSimilarityThreshold: 0.99 });
        expect(t.line(0)).toBe(t.line(1));
        expect(t.line(0)).toContain("0.99");
    });

    test("the Link button", async () => {
        const t = await panes();
        await t.set({ showLinkButton: true });
        expect([0, 1].map((pane) => t.count(pane, ".similar-notes-add-link"))).toEqual([2, 2]);
        await t.set({ showLinkButton: false });
        expect([0, 1].map((pane) => t.count(pane, ".similar-notes-add-link"))).toEqual([0, 0]);
    });

    test("the source chunk", async () => {
        const t = await panes();
        for (const pane of [0, 1]) await t.expandFirst(pane);
        expect(t.text(0)).not.toContain("my text");
        await t.set({ showSourceChunk: true });
        expect(t.text(0)).toContain("my text");
        expect(t.text(1)).toContain("my text");
    });

    test("a count typed digit by digit ends with the last one, whichever search answers first", async () => {
        const t = await panes();
        t.holdSearches();
        await t.set({ bottomResultCount: 3 });
        await t.set({ bottomResultCount: 4 });
        const right = t.searches.flatMap((path, i) => (path === "right.md" ? [i] : []));
        expect(right).toHaveLength(2);
        await t.release(right[1]);
        await t.release(right[0]);
        expect(t.rows(1)).toEqual(["b1", "b2", "b3", "b4"]);
        expect(t.searches).toHaveLength(4);
    });

    test("the list for an earlier count is not shown when it answers first", async () => {
        const t = await panes();
        t.holdSearches();
        await t.set({ bottomResultCount: 1 });
        await t.set({ bottomResultCount: 4 });
        const right = t.searches.flatMap((path, i) => (path === "right.md" ? [i] : []));
        await t.release(right[0]);
        await t.release(right[1]);
        expect(t.rows(1)).toEqual(["b1", "b2", "b3", "b4"]);
    });

    test("a setting of how rows are drawn never searches, also after a failed search", async () => {
        const t = await panes();
        t.failSearches();
        await t.set({ bottomResultCount: 3 });
        t.searches.length = 0;
        await t.set({ showLinkButton: true });
        expect(t.searches.filter((path) => path === "right.md")).toEqual([]);
    });

    test("a note is searched again after the frontmatter setting changed", async () => {
        const t = await panes();
        await t.reopenRight();
        expect(t.searches).toEqual([]);
        await t.set({ includeFrontmatter: true });
        await t.reopenRight();
        expect(t.searches).toEqual(["right.md"]);
    });

    test("no list and no search for a setting the lists do not show", async () => {
        const t = await panes();
        let models = 0;
        t.coordinator.getNoteBottomViewModelObservable().subscribe(() => models++);
        await t.set({ usageStats: { daily: {}, total: { tokens: 1, requestCount: 1, firstUseDate: "" } } });
        expect(models).toBe(1); // the one every new subscriber gets
        expect(t.searches).toEqual([]);
    });
});

describe("a pane beside the active one", () => {
    test("is not searched by a settings change before it is selected", async () => {
        const t = await panes({ leftSearched: false });
        await t.set({ bottomResultCount: 3 });
        expect(t.rows(0)).toEqual([]);
        expect(t.searches).toEqual(["right.md"]);
    });

    test("keeps its list when the search fails", async () => {
        const t = await panes();
        t.failSearches();
        await t.set({ bottomResultCount: 3 });
        expect(t.rows(0)).toEqual(["a1", "a2"]);
    });

    test("shows the last of two changes, whichever search answers first", async () => {
        const t = await panes();
        t.holdSearches();
        await t.set({ bottomResultCount: 3 });
        await t.set({ bottomResultCount: 4 });
        const left = t.searches.flatMap((path, i) => (path === "left.md" ? [i] : []));
        expect(left).toHaveLength(2);
        await t.release(left[1]);
        await t.release(left[0]);
        expect(t.rows(0)).toEqual(["a1", "a2", "a3", "a4"]);
    });

    test("drops the answer for a note it has left", async () => {
        const t = await panes();
        t.holdSearches();
        await t.set({ bottomResultCount: 3 });
        await t.release(t.searches.indexOf("right.md"));
        await t.openInLeft("right.md");
        await t.release(t.searches.indexOf("left.md"));
        expect(t.rows(0)).toEqual(["b1", "b2", "b3"]);
    });

    test("keeps its list while a model is loading", async () => {
        const t = await panes();
        t.coordinator.setWaiting({ kind: "loading" });
        await t.set({ bottomResultCount: 3 });
        expect(t.rows(0)).toEqual(["a1", "a2"]);
        expect(t.searches).toEqual([]);
    });

    test("stops listening when the panels are gone", async () => {
        const t = await panes();
        expect(t.coordinator.listsOutdated$.observed).toBe(true);
        await act(async () => t.manager.onUnload());
        expect(t.coordinator.listsOutdated$.observed).toBe(false);
    });
});
