import { fireEvent, render } from "@testing-library/react";
import { TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { SearchResult, type SimilarNoteEntry } from "../SearchResultRow";

const note: SimilarNoteEntry = {
    file: new TFile("work/Beta.md"),
    title: "Beta",
    similarity: 0.9,
    preview: "",
    isLinked: false,
};

function shownRow() {
    const onNoteClick = vi.fn();
    const { container } = render(
        <SearchResult
            note={note}
            handlers={{ onNoteClick, onPassageClick: vi.fn(), onNoteHover: vi.fn(), onContextMenu: vi.fn() }}
            noteDisplayMode="title"
            allSimilarNotes={[note]}
            isCollapsed
            onToggleCollapse={vi.fn()}
        />
    );
    return { onNoteClick, row: container.querySelector<HTMLElement>(".search-result-file-title")! };
}

describe("SearchResult: the similar passage", () => {
    it("asks for its place on a press or a middle press, and the part of the open note does not", () => {
        const onPassageClick = vi.fn();
        const handlers = { onNoteClick: vi.fn(), onPassageClick, onNoteHover: vi.fn(), onContextMenu: vi.fn() };
        const shown = { ...note, preview: "The similar passage", sourceChunk: "My own text" };
        const { getByText } = render(
            <SearchResult
                note={shown}
                handlers={handlers}
                noteDisplayMode="title"
                allSimilarNotes={[shown]}
                isCollapsed={false}
                onToggleCollapse={vi.fn()}
            />
        );
        fireEvent.click(getByText("The similar passage"));
        fireEvent(getByText("The similar passage"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
        fireEvent.click(getByText("My own text"));
        // Obsidian answers a finger on anything "tappable".
        expect(getByText("The similar passage")).toHaveClass("tappable");
        expect(getByText("My own text").closest(".tappable")).toBeNull();
        expect(onPassageClick.mock.calls.map(([, file, passage]) => [file, passage])).toEqual([
            [note.file, "The similar passage"],
            [note.file, "The similar passage"],
        ]);
        expect(handlers.onNoteClick).not.toHaveBeenCalled();
    });
});

describe("SearchResult: mouse buttons on the row", () => {
    it.each([
        [1, 1],
        [2, 0],
    ])("button %i opens the note %i times", (button, times) => {
        const { row, onNoteClick } = shownRow();
        fireEvent(row, new MouseEvent("auxclick", { bubbles: true, button }));
        expect(onNoteClick).toHaveBeenCalledTimes(times);
        if (times) expect(onNoteClick.mock.calls[0][1]).toBe(note.file);
    });

    it("keeps a middle press from starting the scroll mode, and a left press from nothing", () => {
        const { row } = shownRow();
        // fireEvent returns false when the default action was prevented.
        expect(fireEvent.mouseDown(row, { button: 1 })).toBe(false);
        expect(fireEvent.mouseDown(row, { button: 0 })).toBe(true);
    });
});
