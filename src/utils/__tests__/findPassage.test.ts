import { describe, expect, it } from "vitest";
import { findPassage } from "../findPassage";

const NOTE = "---\ntags: x\n---\n# Title\n\nThe first line of the passage.\n\nThe second line of the passage.\n\nThe end.";
const found = (text: string, passage: string) => {
    const range = findPassage(text, passage);
    return range && text.slice(...range);
};

describe("findPassage", () => {
    it("finds the whole passage", () => {
        const passage = "The first line of the passage.\n\nThe second line of the passage.";
        expect(findPassage(NOTE, passage)).toEqual([NOTE.indexOf("The first"), NOTE.indexOf("\n\nThe end")]);
        expect(found(NOTE, `\n${passage}\n `)).toBe(passage);
    });

    it("finds the first line still there when the rest was changed", () => {
        expect(found(NOTE, "A line that is gone from the note.\n\n  The second line of the passage.\nMore text")).toBe(
            "The second line of the passage."
        );
    });

    it("does not take a short line for the place", () => {
        expect(findPassage(NOTE, "# Title\nThis line is not in the note.")).toBeNull();
    });

    it("finds nothing for text that is gone, and for no text", () => {
        expect(findPassage(NOTE, "This line is not in the note.")).toBeNull();
        expect(findPassage(NOTE, " \n")).toBeNull();
        expect(findPassage("", "The first line of the passage.")).toBeNull();
    });
});
