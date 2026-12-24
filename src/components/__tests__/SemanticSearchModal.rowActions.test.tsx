import { fireEvent } from "@testing-library/react";
import { act } from "react";
import { TFile, type App } from "obsidian";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchService } from "@/domain/service/TextSearchService";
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
    const files = new Map(PATHS.map((p) => [p, new TFile(p)]));
    const opened: { path: string; newTab: boolean }[] = [];
    const editor = { text: "", replaceSelection: (s: string) => (editor.text += s) };
    const view = { editor, file: new TFile("draft.md"), getMode: () => "source" };
    const app = {
        vault: { getAbstractFileByPath: (p: string) => files.get(p) ?? null },
        metadataCache: {
            getFileCache: () => ({}),
            fileToLinktext: (f: TFile) => baseName(f.path),
        },
        workspace: {
            getActiveViewOfType: () => view,
            openLinkText: async (path: string, _source: string, newTab: boolean) => {
                opened.push({ path, newTab });
            },
        },
    } as unknown as App;
    return { app, opened, editor };
}

async function searchedModal() {
    const { app, opened, editor } = fakeApp();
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
        opened,
        editor,
        search,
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
        expect(modal.opened.map((o) => [baseName(o.path), o.newTab])).toEqual([[title, false]]);
        expect(modal.isClosed()).toBe(true);
    });

    test.each([{ metaKey: true }, { ctrlKey: true }])("clicking a row with %o opens it in a new tab", async (modifier) => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.click(modal.row("Beta"), modifier);
        });
        expect(modal.opened).toEqual([{ path: "work/Beta.md", newTab: true }]);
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
        expect(modal.opened).toEqual([{ path: "work/Beta.md", newTab: false }]);
    });

    test("Alt+Enter inserts a link to the highlighted row", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        modal.press("Enter", { altKey: true });
        expect(modal.editor.text).toBe("[[Beta]] ");
    });

    test("pointing at a row highlights it, and Enter opens it", async () => {
        const modal = await searchedModal();
        act(() => {
            fireEvent.mouseEnter(modal.row("Gamma"));
        });
        expect(modal.highlighted()).toEqual(["Gamma"]);
        modal.press("Enter");
        expect(modal.opened).toEqual([{ path: "home/Gamma.md", newTab: false }]);
    });

    test("a new search puts the highlight back on the first row", async () => {
        const modal = await searchedModal();
        modal.press("ArrowDown");
        await modal.search("city on a hill");
        expect(modal.highlighted()).toEqual(["Alpha"]);
    });
});
