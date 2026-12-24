import { MarkdownView } from "obsidian";
import type { App, WorkspaceLeaf } from "obsidian";
import { NEVER, Subject } from "rxjs";
import { describe, expect, it } from "vitest";
import { NoteBottomViewManager } from "../NoteBottomViewManager";
import type { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

// One note as Obsidian 1.15 builds it: the editor's sizer and the reading
// view footer (off the page until the reading view is drawn). The single
// backlinks element moves between them when the note switches modes.
function openNote(path: string) {
    const view = new MarkdownView();
    view.file = { path };
    const leaf = { view } as unknown as WorkspaceLeaf;
    view.leaf = leaf;
    const sizer = document.createElement("div");
    sizer.className = "cm-sizer";
    view.containerEl.appendChild(sizer);
    const footerEl = document.createElement("div");
    footerEl.className = "mod-footer mod-ui";
    const backlinks = document.createElement("div");
    backlinks.className = "embedded-backlinks";
    sizer.appendChild(backlinks);
    Object.assign(view, { previewMode: { renderer: { footer: { el: footerEl } } } });
    return { leaf, view, sizer, footerEl, backlinks };
}

function managerFor(leaves: WorkspaceLeaf[]) {
    const app = {
        workspace: { getLeavesOfType: () => leaves },
        vault: { getName: () => "vault" },
    } as unknown as App;
    const coordinator = {
        getNoteBottomViewModelObservable: () => NEVER,
        rowChanges$: NEVER,
        listsOutdated$: NEVER,
        listForPane: async () => null,
    } as unknown as SimilarNoteCoordinator;
    const showAtBottom$ = new Subject<boolean>();
    const manager = new NoteBottomViewManager(app, coordinator, true, showAtBottom$);
    return { manager, showAtBottom$ };
}

const mutationsDelivered = () => new Promise((resolve) => setTimeout(resolve, 0));

function panelIn(view: MarkdownView, footerEl: HTMLElement): HTMLElement | null {
    return (
        view.containerEl.querySelector<HTMLElement>(".embedded-similar-notes") ??
        footerEl.querySelector<HTMLElement>(".embedded-similar-notes")
    );
}

// Covers the real creation and teardown wiring around BottomPanelAnchor
// (host integration spec, section 5), not the anchor on its own.
describe("NoteBottomViewManager bottom panel placement", () => {
    it("moves a panel it created into the reading view when the note switches modes", async () => {
        const note = openNote("a.md");
        const { manager } = managerFor([note.leaf]);
        await manager.onActiveLeafChange(note.leaf);
        const panel = panelIn(note.view, note.footerEl);
        expect(panel?.nextSibling).toBe(note.backlinks);

        note.footerEl.appendChild(note.backlinks);
        await mutationsDelivered();

        expect(panel?.parentElement).toBe(note.footerEl);
        expect(panel?.nextSibling).toBe(note.backlinks);
        await manager.onUnload();
    });

    it.each([
        ["the note's tab closes", async (m: NoteBottomViewManager, s: Subject<boolean>, leaves: WorkspaceLeaf[]) => {
            leaves.length = 0;
            await m.onLayoutChange();
        }],
        ["the setting turns the panel off", async (_m: NoteBottomViewManager, s: Subject<boolean>) => {
            s.next(false);
        }],
        ["the plugin unloads", async (m: NoteBottomViewManager) => {
            await m.onUnload();
        }],
    ])("does not put the panel back after %s", async (_when, remove) => {
        const note = openNote("a.md");
        const leaves = [note.leaf];
        const { manager, showAtBottom$ } = managerFor(leaves);
        await manager.onActiveLeafChange(note.leaf);
        expect(panelIn(note.view, note.footerEl)).not.toBeNull();

        await remove(manager, showAtBottom$, leaves);
        await mutationsDelivered();
        note.footerEl.appendChild(note.backlinks);
        await mutationsDelivered();
        note.sizer.appendChild(note.backlinks);
        await mutationsDelivered();

        expect(panelIn(note.view, note.footerEl)).toBeNull();
    });
});
