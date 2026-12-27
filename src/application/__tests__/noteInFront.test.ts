import { type App, MarkdownView, TFile } from "obsidian";
import { NEVER } from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LeafViewCoordinator } from "../LeafViewCoordinator";
import type { SettingsService } from "../SettingsService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

// Obsidian-host-integration spec §6: a tab closed while the sidebar has the
// focus brings another note to the front, and no file-open says so.

/** Shown by another plugin's own view, not a markdown view. */
const kanban = new TFile("kanban.md");

function setup() {
    let front: TFile | null = null;
    const viewOf = (file: TFile | null) => (file?.extension === "md" && file !== kanban ? Object.assign(new MarkdownView(), { file }) : { file });
    const workspace = {
        getActiveViewOfType: () => null,
        getMostRecentLeaf: () => (front ? { view: viewOf(front) } : null),
        getActiveFile: () => front,
        getLeavesOfType: () => [],
        activeEditor: null,
    };
    const settingsService = {
        get: () => ({ showAtBottom: false }),
        getNewSettingsObservable: () => NEVER,
    } as unknown as SettingsService;
    const coordinator = new SimilarNoteCoordinator(
        {} as never, { onLinksResolved: () => () => undefined } as never, {} as never, settingsService, () => false, (_, name) => name
    );
    const shown: (string | null)[] = [];
    coordinator.getNoteBottomViewModelObservable().subscribe((view) => shown.push(view.currentFile?.path ?? null));
    const searched: string[] = [];
    vi.spyOn(coordinator, "emitNoteBottomViewModel").mockImplementation(async (file) => void searched.push(file.path));
    const views = new LeafViewCoordinator({ workspace } as unknown as App, coordinator, settingsService);
    return {
        views, coordinator, searched, shown,
        /** `file` comes to the front; Obsidian says so with a file-open, or only with a layout-change. */
        bring: async (file: TFile | null, fileOpen: boolean) => {
            front = file;
            void views.onLayoutChange();
            if (fileOpen) await coordinator.onFileOpen(file);
            await vi.advanceTimersByTimeAsync(1000);
        },
    };
}

describe("the note in front changes without a file-open", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const main = new TFile("main.md"), tea = new TFile("tea.md");

    test("the lists follow it", async () => {
        const t = setup();
        await t.bring(tea, true);
        await t.bring(main, false);
        expect(t.searched).toEqual(["tea.md", "main.md"]);
    });

    test("a note Obsidian does announce is searched once", async () => {
        const t = setup();
        await t.bring(main, true);
        await t.bring(tea, true);
        await t.bring(tea, false);
        expect(t.searched).toEqual(["main.md", "tea.md"]);
    });

    test("a note in another plugin's view stays the one opened last", async () => {
        const t = setup();
        const before = t.shown.length;
        await t.bring(kanban, true);
        await t.bring(kanban, false);
        expect(t.searched).toEqual(["kanban.md"]);
        expect(t.shown).toHaveLength(before); // never emptied
    });

    test("the last note closed, or a canvas left in front, empties the sidebar once", async () => {
        for (const rest of [null, new TFile("board.canvas")]) {
            const t = setup();
            await t.bring(tea, true);
            const before = t.shown.length;
            await t.bring(rest, false);
            await t.bring(rest, false);
            expect(t.shown.slice(before)).toEqual([null]);
        }
    });

    test("nothing runs before the startup has shown a note, or after the plugin is off", async () => {
        const t = setup();
        await t.bring(main, false);
        expect(t.searched).toEqual([]);
        await t.coordinator.onFileOpen(tea);
        void t.views.onLayoutChange();
        await t.views.onUnload();
        await vi.advanceTimersByTimeAsync(1000);
        expect(t.searched).toEqual(["tea.md"]);
    });
});
