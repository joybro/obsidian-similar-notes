import { fireEvent } from "@testing-library/react";
import { act } from "react";
import { TFile, type App } from "obsidian";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchService } from "@/domain/service/TextSearchService";
import { FakeVault } from "@/application/__tests__/fixtures/fakeVault";
import { SemanticSearchModal } from "../SemanticSearchModal";

const withObsidianHelpers = (el: HTMLElement) =>
    Object.assign(el, {
        empty: () => el.replaceChildren(),
        addClass: (c: string) => el.classList.add(c),
        removeClass: (c: string) => el.classList.remove(c),
    });

// jsdom has no layout; the selected row scrolls itself into view.
Element.prototype.scrollIntoView = () => {};

const PATHS = ["work/Alpha.md", "work/Beta.md", "home/Gamma.md"];
const baseName = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

/** An app that remembers which notes were opened and what was typed into the editor. */
function fakeApp() {
    const vault = new FakeVault();
    for (const path of PATHS) vault.add(path);
    const opened: { path: string; pane: string | boolean }[] = [];
    const editor = { text: "", replaceSelection: (s: string) => (editor.text += s) };
    const view = { editor, file: new TFile("draft.md"), getMode: () => "source" };
    const app = {
        vault,
        metadataCache: { getFileCache: () => ({}) },
        fileManager: { generateMarkdownLink: (f: TFile) => `[[${baseName(f.path)}]]` },
        workspace: {
            getActiveViewOfType: () => view,
            openLinkText: async (path: string, _source: string, pane: string | boolean) => {
                opened.push({ path, pane });
            },
        },
    } as unknown as App;
    return { app, vault, opened, editor };
}

async function searchedModal() {
    const { app, vault, opened, editor } = fakeApp();
    const service = {
        findSimilarNotesFromText: async () => ({
            similarNotes: PATHS.map((p, i) => new SimilarNote(baseName(p), p, 0.9 - i / 10, "body", "q")),
            tokenCount: 1,
            maxTokens: 512,
            isOverLimit: false,
        }),
    } as unknown as TextSearchService;
    const modal = new SemanticSearchModal(app, service, "title");
    withObsidianHelpers(modal.modalEl);
    withObsidianHelpers(modal.contentEl);
    document.body.appendChild(modal.modalEl);
    let closed = false;
    modal.close = () => {
        closed = true;
        modal.onClose();
    };
    act(() => modal.onOpen());
    const input = modal.modalEl.querySelector("input")!;

    const search = async (query: string) => {
        act(() => {
            fireEvent.change(input, { target: { value: query } });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
    };
    await search("city");

    const rows = () => Array.from(modal.modalEl.querySelectorAll<HTMLElement>(".suggestion-item"));
    const titleOf = (el: Element) => el.querySelector(".suggestion-title")!.textContent;
    return {
        vault,
        opened,
        editor,
        search,
        change: (run: () => void) => act(run),
        titles: () => rows().map(titleOf),
        line: () => modal.modalEl.querySelector(".prompt-empty-state")?.textContent ?? null,
        isClosed: () => closed,
        /** The row that shows this title, found the way a user finds it. */
        row: (title: string) => rows().find((el) => titleOf(el) === title)!,
        highlighted: () => rows().filter((el) => el.classList.contains("is-selected")).map(titleOf),
        press: (key: string, modifiers = {}) =>
            act(() => {
                fireEvent.keyDown(input, { key, ...modifiers });
            }),
    };
}

describe("SemanticSearchModal: the row acted on is the note that opens", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    test.each(["Alpha", "Beta", "Gamma"])("clicking %s opens that note and closes the modal", async (title) => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.click(modal.row(title));
        });
        expect(modal.opened.map((o) => [baseName(o.path), o.pane])).toEqual([[title, false]]);
        expect(modal.isClosed()).toBe(true);
    });

    // The mock's platform is Linux: Ctrl is Obsidian's modifier, Cmd (meta) the extra one.
    const PANES = [
        [{ ctrlKey: true }, "tab"],
        [{ metaKey: true }, true],
        [{ ctrlKey: true, altKey: true }, "split"],
        [{ ctrlKey: true, altKey: true, shiftKey: true }, "window"],
    ] as const;

    test.each(PANES)("clicking a row with %o opens it in: %s", async (modifiers, pane) => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.click(modal.row("Beta"), modifiers);
        });
        expect(modal.opened).toEqual([{ path: "work/Beta.md", pane }]);
        expect(modal.editor.text).toBe("");
        expect(modal.isClosed()).toBe(true);
    });

    test.each(PANES)("Enter with %o opens the highlighted row in: %s", async (modifiers, pane) => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.press("Enter", modifiers);
        expect(modal.opened).toEqual([{ path: "work/Beta.md", pane }]);
        expect(modal.editor.text).toBe("");
        expect(modal.vault.getAbstractFileByPath("city.md")).toBeNull();
    });

    test("a middle click opens the row in a new tab, a right click opens nothing", async () => {
        const modal = await searchedModal();
        const auxClick = (button: number) =>
            act(() => {
                fireEvent(modal.row("Beta"), new MouseEvent("auxclick", { bubbles: true, button }));
            });
        auxClick(2);
        expect(modal.opened).toEqual([]);
        auxClick(1);
        expect(modal.opened).toEqual([{ path: "work/Beta.md", pane: "tab" }]);
    });

    test("Alt+click inserts a link to the clicked row and keeps the modal open", async () => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.click(modal.row("Beta"), { altKey: true });
        });
        act(() => {
            fireEvent.click(modal.row("Gamma"), { altKey: true });
        });
        expect(modal.editor.text).toBe("[[Beta]] [[Gamma]] ");
        expect(modal.opened).toEqual([]);
        expect(modal.isClosed()).toBe(false);
    });

    test("the arrow keys move the highlight, and Enter opens the highlighted row", async () => {
        const modal = await searchedModal();
        expect(modal.highlighted()).toEqual(["Alpha"]);
        modal.press("ArrowDown");
        modal.press("ArrowDown");
        expect(modal.highlighted()).toEqual(["Gamma"]);
        // Past the last row the highlight stays.
        modal.press("ArrowDown");
        expect(modal.highlighted()).toEqual(["Gamma"]);
        modal.press("ArrowUp");
        expect(modal.highlighted()).toEqual(["Beta"]);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "work/Beta.md", pane: false }]);
    });

    test("Alt+Enter inserts a link to the highlighted row", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.press("Enter", { altKey: true });
        expect(modal.editor.text).toBe("[[Beta]] ");
    });

    test("moving the mouse over a row highlights it, and Enter opens it", async () => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.mouseMove(modal.row("Gamma"));
        });
        expect(modal.highlighted()).toEqual(["Gamma"]);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "home/Gamma.md", pane: false }]);
    });

    // Chromium sends these when a row is drawn or scrolled under a mouse that lies still.
    test("a row that comes under a still mouse is not highlighted", async () => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.mouseOver(modal.row("Gamma"));
            fireEvent.mouseEnter(modal.row("Gamma"));
        });
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "work/Alpha.md", pane: false }]);
    });

    test("a new search puts the highlight back on the first row", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        await modal.search("city on a hill");
        expect(modal.highlighted()).toEqual(["Alpha"]);
    });

    test.each([
        ["composing", { isComposing: true }],
        ["ending a composition in WebKit", { keyCode: 229 }],
    ])("keys of an input method %s are left to it", async (_name, event) => {
        const modal = await searchedModal();
        modal.press("ArrowDown", event);
        expect(modal.highlighted()).toEqual(["Alpha"]);
        modal.press("Enter", event);
        modal.press("Enter", { ...event, shiftKey: true });
        modal.press("Escape", event);
        expect(modal.opened).toEqual([]);
        expect(modal.isClosed()).toBe(false);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "work/Alpha.md", pane: false }]);
    });

    test("a deleted note leaves the results, and the highlight stays on its note", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.change(() => modal.vault.remove("work/Alpha.md"));
        expect(modal.titles()).toEqual(["Beta", "Gamma"]);
        expect(modal.highlighted()).toEqual(["Beta"]);
        modal.change(() => modal.vault.remove("work/Beta.md"));
        expect(modal.highlighted()).toEqual(["Gamma"]);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "home/Gamma.md", pane: false }]);
    });

    test("deleting below the highlight keeps it, deleting the highlighted last row moves it up", async () => {
        const modal = await searchedModal();
        modal.change(() => modal.vault.remove("work/Beta.md"));
        expect(modal.highlighted()).toEqual(["Alpha"]);
        modal.press("ArrowDown");
        modal.change(() => modal.vault.remove("home/Gamma.md"));
        expect(modal.highlighted()).toEqual(["Alpha"]);
        modal.change(() => modal.vault.remove("work/Alpha.md"));
        expect(modal.titles()).toEqual([]);
        expect(modal.line()).toBe("No similar notes found");
        // The next search starts on its first row.
        modal.change(() => modal.vault.add("work/Beta.md"));
        await modal.search("city again");
        expect(modal.highlighted()).toEqual(["Beta"]);
    });

    test("a renamed note shows its new name and opens under it", async () => {
        const modal = await searchedModal();
        modal.change(() => modal.vault.rename("work/Beta.md", "work/New name.md"));
        expect(modal.titles()).toEqual(["Alpha", "New name", "Gamma"]);
        act(() => {
            fireEvent.click(modal.row("New name"));
        });
        expect(modal.opened).toEqual([{ path: "work/New name.md", pane: false }]);
    });

    test("a note the index still has under an old path is not a result", async () => {
        const modal = await searchedModal();
        modal.change(() => modal.vault.rename("work/Beta.md", "work/New name.md"));
        await modal.search("city on a hill");
        expect(modal.titles()).toEqual(["Alpha", "Gamma"]);
    });

    test("deleting the highlighted note highlights the one that takes its place", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.change(() => modal.vault.remove("work/Beta.md"));
        expect(modal.highlighted()).toEqual(["Gamma"]);
    });

    // Obsidian sends the events of a folder's notes one after the other, before the list is drawn again.
    test("a deleted folder takes all its notes out of the results", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.press("ArrowDown");
        modal.change(() => {
            modal.vault.remove("work/Alpha.md");
            modal.vault.remove("work/Beta.md");
        });
        expect(modal.titles()).toEqual(["Gamma"]);
        expect(modal.highlighted()).toEqual(["Gamma"]);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "home/Gamma.md", pane: false }]);
    });

    test("the last notes deleted together leave the highlight on a row", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.press("ArrowDown");
        modal.change(() => {
            modal.vault.remove("home/Gamma.md");
            modal.vault.remove("work/Beta.md");
        });
        expect(modal.titles()).toEqual(["Alpha"]);
        expect(modal.highlighted()).toEqual(["Alpha"]);
    });

    test.each(["Alpha", "Beta"])("%s of a renamed folder opens under its new path", async (title) => {
        const modal = await searchedModal();
        modal.change(() => modal.vault.renameFolder({ "work/Alpha.md": "job/Alpha.md", "work/Beta.md": "job/Beta.md" }));
        expect(modal.titles()).toEqual(["Alpha", "Beta", "Gamma"]);
        act(() => {
            fireEvent.click(modal.row(title));
        });
        expect(modal.opened).toEqual([{ path: `job/${title}.md`, pane: false }]);
    });

    test("changes to another note do nothing, and closing stops listening", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.change(() => modal.vault.add("other.md"));
        modal.change(() => modal.vault.rename("other.md", "other 2.md"));
        modal.change(() => modal.vault.remove("other 2.md"));
        expect(modal.titles()).toEqual(["Alpha", "Beta", "Gamma"]);
        expect(modal.highlighted()).toEqual(["Beta"]);
        expect(modal.vault.listenerCount).toBe(2);
        modal.press("Escape");
        expect(modal.vault.listenerCount).toBe(0);
    });
});
