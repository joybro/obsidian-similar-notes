import { describe, expect, it } from "vitest";
import { gapBeforeLinkAtEnd } from "../linkAtEnd";

describe("gapBeforeLinkAtEnd", () => {
    it.each([
        ["an empty note", "", ""],
        ["text", "Text", "\n"],
        ["text and a line break", "Text\n", ""],
        ["text and a blank line", "Text\n\n", ""],
        ["links added before", "> Quote\n\n[[A]]\n[[B]]\n", ""],
        ["a table", "| a |\n|---|\n| b |\n", ""],
        ["code", "```\n- x\n\ny\n```\n", ""],
        ["a heading", "## End", "\n"],
        ["properties only", "---\na: b\n---\n", ""],
        ["tags", "#one #two\n", ""],
        ["a minus or a number that starts no list", "-5 degrees\n2.5 km\n", ""],
        ["a caret inside a line", "2 ^3 is eight\n", ""],
    ])("puts the link on the next line after %s", (_name, text, gap) => {
        expect(gapBeforeLinkAtEnd(text)).toBe(gap);
    });

    it.each([
        ["a named paragraph", "Text ^said"],
        ["a named table", "| a |\n|---|\n| b |\n\n^tab"],
        ["a quote", "> Quote"],
        ["a callout", "> [!note] Title\n> Inside"],
        ["a bullet", "- one\n- two"],
        ["an empty bullet", "- one\n-"],
        ["a numbered list", "1. one\n2) two"],
        ["a task", "* [ ] one"],
        ["a second paragraph of a list item", "- one\n\n  more"],
        ["a list right after text", "Text\n+ one\nstill one"],
        ["a footnote", "Text[^1]\n\n[^1]: Source"],
        ["HTML", "<div>Box</div>"],
        ["an HTML comment", "<!-- x -->"],
    ])("leaves a blank line after %s", (_name, text) => {
        expect(gapBeforeLinkAtEnd(text)).toBe("\n\n");
        expect(gapBeforeLinkAtEnd(`${text}\n`)).toBe("\n");
        expect(gapBeforeLinkAtEnd(`${text}\n\n`)).toBe("");
        expect(gapBeforeLinkAtEnd(`${text.replace(/\n/g, "\r\n")}\r\n`)).toBe("\n");
    });
});
