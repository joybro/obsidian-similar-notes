import { act } from "react";
import { MarkdownView, TFile } from "obsidian";
import type { App, Vault, WorkspaceLeaf } from "obsidian";
import { NEVER, Subject } from "rxjs";
import { describe, expect, onTestFinished, test } from "vitest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import { NoteBottomViewManager } from "../NoteBottomViewManager";
import type { SettingsService } from "../SettingsService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";
import { FakeVault } from "./fixtures/fakeVault";

type LinksListener = (path: string, linkedPaths: string[]) => void;

/** The resolved links of the vault: listeners hear of a note whenever its links are resolved again. */
class FakeLinks {
    private readonly targets = new Map<string, string[]>();
    readonly listeners = new Set<LinksListener>();
    of(path: string): string[] {
        return this.targets.get(path) ?? [];
    }
    listen(listener: LinksListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    set(path: string, targets: string[]): void {
        this.targets.set(path, targets);
        this.listeners.forEach((listener) => listener(path, targets));
    }
}

const LISTS: Record<string, string[]> = {
    "left.md": ["a1.md", "a2.md", "a3.md"],
    "right.md": ["b1.md", "b2.md", "b3.md"],
    "third.md": ["c1.md"],
};

/** Two panes with the real panels and coordinator, sending the events Obsidian 1.16 sends. */
async function twoPanes() {
    const vault = new FakeVault();
    for (const [path, list] of Object.entries(LISTS)) [path, ...list].forEach((p) => vault.add(p));
    const settings = {
        modelProvider: "builtin", noteDisplayMode: "title", sidebarResultCount: 3, bottomResultCount: 2,
        minSimilarityThreshold: 0, excludeRegexPatterns: [], showLinkButton: false,
    };
    const excluded = new Set<string>();
    const links = new FakeLinks();
    const coordinator = new SimilarNoteCoordinator(
        vault as unknown as Vault,
        {
            findByFile: async (file: TFile) => ({ path: file.path, title: file.basename, content: "text", links: links.of(file.path) }),
            onLinksResolved: (callback: LinksListener) => links.listen(callback),
        } as unknown as NoteRepository,
        {
            findSimilarNotesWithStatus: async ({ path }: { path: string }) => {
                await slowSearch;
                const notes = LISTS[path].map((p) => new SimilarNote(new TFile(p).basename, p, 0.9, "body", "source", links.of(path).includes(p)));
                return { notes, status: "ok" };
            },
        } as unknown as SimilarNoteFinder,
        { get: () => settings, getNewSettingsObservable: () => NEVER } as unknown as SettingsService,
        (path) => excluded.has(path)
    );
    const stop = coordinator.watchVault();

    let slowSearch: Promise<void> | undefined;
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
    /** Obsidian sends file-open only when the active note is another one than before. */
    const focus = (pane: number) => act(async () => {
        await manager.onActiveLeafChange(leaves[pane]);
        const file = viewOf(pane).file;
        if (file !== active) {
            active = file;
            void coordinator.onFileOpen(file);
        }
        await settle();
    });
    await focus(0);
    await focus(1);
    return {
        vault, excluded, links, focus, coordinator, manager, stop,
        /** Searches from now on wait until the returned function is called. */
        holdSearches: () => {
            let release!: () => void;
            slowSearch = new Promise((resolve) => (release = resolve));
            return () => act(async () => { release(); await settle(); });
        },
        /** Opens a note in a pane, which becomes the active one or stays in the background. */
        openIn: async (pane: number, path: string, activate: boolean) => {
            viewOf(pane).file = vault.getFileByPath(path)!;
            if (activate) await focus(pane);
            await act(async () => { await manager.onLayoutChange(); await settle(); });
        },
        change: (run: () => void) => act(async () => { run(); await settle(); }),
        rows: (pane: number) => [...viewOf(pane).containerEl.querySelectorAll(".search-result .tree-item-inner")].map(
            (el) => `${el.textContent} <${el.getAttribute("title")}>`
        ),
        line: (pane: number) => viewOf(pane).containerEl.querySelector(".search-empty-state")?.textContent ?? null,
    };
}

const A1 = "a1 <a1.md>", A2 = "a2 <a2.md>", A3 = "a3 <a3.md>";
const RIGHT = ["b1 <b1.md>", "b2 <b2.md>"];

describe("the linked tag", () => {
    const LINKED_A2 = "linkeda2 <a2.md>";

    test("comes and goes in a pane beside the active one", async () => {
        const t = await twoPanes();
        await t.change(() => t.links.set("left.md", ["a2.md"]));
        expect(t.rows(0)).toEqual([A1, LINKED_A2]);
        expect(t.rows(1)).toEqual(RIGHT);
        await t.change(() => t.links.set("left.md", []));
        expect(t.rows(0)).toEqual([A1, A2]);
    });

    test("comes and goes in the active pane without a search", async () => {
        const t = await twoPanes();
        const release = t.holdSearches();
        await t.change(() => t.links.set("right.md", ["b1.md"]));
        expect(t.rows(1)).toEqual(["linkedb1 <b1.md>", "b2 <b2.md>"]);
        await t.change(() => t.links.set("right.md", []));
        expect(t.rows(1)).toEqual(RIGHT);
        await release();
    });

    test("is for the note that has the link, not for every list with the target", async () => {
        const t = await twoPanes();
        await t.change(() => t.links.set("third.md", ["a1.md", "b1.md"]));
        expect(t.rows(0)).toEqual([A1, A2]);
        expect(t.rows(1)).toEqual(RIGHT);
    });

    test("is current when the user comes back to a note whose links changed meanwhile", async () => {
        const t = await twoPanes();
        await t.change(() => t.links.set("left.md", ["a1.md"]));
        await t.focus(0);
        expect(t.rows(0)).toEqual(["linkeda1 <a1.md>", A2]);
    });

    test("stays on a linked note that is renamed, and shows on the row that takes a free place", async () => {
        const t = await twoPanes();
        await t.change(() => t.links.set("left.md", ["a2.md", "a3.md"]));
        await t.change(() => t.vault.rename("a2.md", "new.md"));
        expect(t.rows(0)).toEqual([A1, "linkednew <new.md>"]);
        await t.change(() => t.vault.remove("a1.md"));
        expect(t.rows(0)).toEqual(["linkednew <new.md>", "linkeda3 <a3.md>"]);
    });

    test("stops following when the plugin stops", async () => {
        const t = await twoPanes();
        expect(t.links.listeners.size).toBe(1);
        t.stop();
        expect(t.links.listeners.size).toBe(0);
        expect(t.vault.listenerCount).toBe(0);
    });
});

describe("the panel of a pane beside the active one", () => {
    test("drops the row of a deleted note, and the next one takes its place", async () => {
        const t = await twoPanes();
        expect(t.rows(0)).toEqual([A1, A2]);
        await t.change(() => t.vault.remove("a1.md"));
        expect(t.rows(0)).toEqual([A2, A3]);
        expect(t.rows(1)).toEqual(RIGHT);
    });

    test("shows a renamed note under its new name", async () => {
        const t = await twoPanes();
        await t.change(() => t.vault.rename("a2.md", "sub/new.md"));
        expect(t.rows(0)).toEqual([A1, "new <sub/new.md>"]);
        expect(t.rows(1)).toEqual(RIGHT);
    });

    test("keeps its rows while a folder is renamed", async () => {
        const t = await twoPanes();
        await t.change(() => t.vault.renameFolder({ "a1.md": "sub/a1.md", "a2.md": "sub/a2.md" }));
        expect(t.rows(0)).toEqual(["a1 <sub/a1.md>", "a2 <sub/a2.md>"]);
    });

    test("drops a note moved to an excluded place", async () => {
        const t = await twoPanes();
        t.excluded.add("private/a1.md");
        await t.change(() => t.vault.rename("a1.md", "private/a1.md"));
        expect(t.rows(0)).toEqual([A2, A3]);
    });

    test("does not keep the last note's rows when another note is opened in it", async () => {
        const t = await twoPanes();
        await t.openIn(0, "third.md", false);
        expect(t.rows(0)).toEqual([]);
        expect(t.line(0)).toBeNull();
        expect(t.rows(1)).toEqual(RIGHT);
        await t.focus(0);
        expect(t.rows(0)).toEqual(["c1 <c1.md>"]);
    });

    test("the active pane keeps its rows until the new note's results arrive", async () => {
        const t = await twoPanes();
        const release = t.holdSearches();
        await t.openIn(1, "third.md", true);
        expect(t.rows(1)).toEqual(RIGHT);
        await release();
        expect(t.rows(1)).toEqual(["c1 <c1.md>"]);
    });

    test("does not keep the last note's rows when the user leaves it before the new note's results arrive", async () => {
        const t = await twoPanes();
        await t.focus(0);
        const release = t.holdSearches();
        await t.openIn(0, "third.md", true);
        expect(t.rows(0)).toEqual([A1, A2]);
        // Going to another pane sends active-leaf-change and file-open, no layout-change.
        await t.focus(1);
        expect(t.rows(0)).toEqual([]);
        expect(t.line(0)).toBeNull();
        await release();
        expect(t.rows(0)).toEqual([]);
        expect(t.rows(1)).toEqual(RIGHT);
        await t.focus(0);
        expect(t.rows(0)).toEqual(["c1 <c1.md>"]);
    });

    test("stops following the vault when the panels are gone", async () => {
        const t = await twoPanes();
        expect(t.coordinator.rowChanges$.observed).toBe(true);
        await act(async () => t.manager.onUnload());
        expect(t.coordinator.rowChanges$.observed).toBe(false);
    });

    test.each([true, false])("shows the active note's list when that note is opened in it (made active: %s)", async (activate) => {
        const t = await twoPanes();
        await t.openIn(0, "right.md", activate);
        expect(t.rows(0)).toEqual(RIGHT);
        expect(t.rows(1)).toEqual(RIGHT);
    });
});
