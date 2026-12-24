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
            handlers={{ onNoteClick, onNoteHover: vi.fn(), onContextMenu: vi.fn() }}
            noteDisplayMode="title"
            allSimilarNotes={[note]}
            isCollapsed
            onToggleCollapse={vi.fn()}
        />
    );
    return { onNoteClick, row: container.querySelector<HTMLElement>(".search-result-file-title")! };
}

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
