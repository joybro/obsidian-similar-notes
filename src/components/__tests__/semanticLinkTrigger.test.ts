import { describe, it, expect } from "vitest";
import { isInsideFencedCode, parseTrigger } from "../semanticLinkTrigger";

describe("parseTrigger (spec item 1: trigger parsing)", () => {
    it("matches the trigger at the start and returns the query + start offset", () => {
        expect(parseTrigger(";;abc", ";;")).toEqual({ query: "abc", startCh: 0 });
    });

    it("uses the LAST trigger occurrence on the line", () => {
        expect(parseTrigger("text ab;;cd", ";;")).toEqual({ query: "cd", startCh: 7 });
    });

    it("keeps spaces in the query (multi-word descriptions)", () => {
        expect(parseTrigger(";;book with zombie", ";;")).toEqual({
            query: "book with zombie",
            startCh: 0,
        });
    });

    it("returns a match with an empty query right after the trigger", () => {
        expect(parseTrigger(";;", ";;")).toEqual({ query: "", startCh: 0 });
    });

    it("returns null when the trigger is absent", () => {
        expect(parseTrigger("no trigger here", ";;")).toBeNull();
    });

    it("supports a custom trigger string", () => {
        expect(parseTrigger("@@hi", "@@")).toEqual({ query: "hi", startCh: 0 });
    });

    it.each(["；；", ";；", "；;"])("matches %s, the ; key with a Japanese or Chinese input method on", (typed) => {
        expect(parseTrigger(`見る${typed}しま；うま`, ";;")).toEqual({ query: "しま；うま", startCh: 2 });
    });

    it("uses the last of a half-width and a full-width trigger", () => {
        expect(parseTrigger(";;a ；；b", ";;")).toEqual({ query: "b", startCh: 4 });
        expect(parseTrigger("；；a ;;b", ";;")).toEqual({ query: "b", startCh: 4 });
    });

    it("leaves a single full-width semicolon in prose alone", () => {
        expect(parseTrigger("我来了；他走了", ";;")).toBeNull();
        expect(parseTrigger("我来了；他走了", ";")).toBeNull();
    });

    it("still matches a trigger that was set to full-width characters", () => {
        expect(parseTrigger("x；；y", "；；")).toEqual({ query: "y", startCh: 1 });
    });

    it("returns null for an empty trigger (feature disabled)", () => {
        expect(parseTrigger("anything", "")).toBeNull();
    });

    it("returns null for a trigger starting with '[' (would collide with [[)", () => {
        expect(parseTrigger("[[abc", "[[")).toBeNull();
    });
});

describe("isInsideFencedCode", () => {
    const inside = (lines: string[], line: number) =>
        isInsideFencedCode((i) => lines[i], line);

    it("is false in prose, before and after a closed block", () => {
        const lines = ["before", "```", "code", "```", "after"];
        expect(inside(lines, 0)).toBe(false);
        expect(inside(lines, 4)).toBe(false);
    });

    it("is true between the fences and on the fence lines", () => {
        const lines = ["before", "```js", "code", "```", "after"];
        expect(inside(lines, 1)).toBe(true);
        expect(inside(lines, 2)).toBe(true);
        expect(inside(lines, 3)).toBe(true);
    });

    it("runs an unclosed block to the end of the note", () => {
        expect(inside(["~~~", "code", "more"], 2)).toBe(true);
    });

    it("closes only on the same fence character, at least as long, with nothing after it", () => {
        const lines = ["````", "```", "~~~~", "```` js", "still code", "`````", "after"];
        expect(inside(lines, 4)).toBe(true);
        expect(inside(lines, 6)).toBe(false);
        expect(inside(["```", "~~~", "code"], 2)).toBe(true);
    });

    it("reads a fence inside a list item or a quote", () => {
        expect(inside(["- item", "    ```", "    code"], 2)).toBe(true);
        expect(inside(["> ```", "> code", "> ```", "> prose"], 1)).toBe(true);
        expect(inside(["> ```", "> code", "> ```", "> prose"], 3)).toBe(false);
    });

    it("reads a fence opened on the list marker line", () => {
        for (const marker of ["- ", "* ", "+ ", "1. ", "2) ", "- [ ] ", "> - "]) {
            const lines = [`${marker}\`\`\`js`, "  code", "  ```", "prose", "more prose"];
            expect(inside(lines, 1), marker).toBe(true);
            expect(inside(lines, 3), marker).toBe(false);
            expect(inside(lines, 4), marker).toBe(false);
        }
    });

    it("does not take inline code that starts a line for a fence", () => {
        expect(inside(["```inline``` words", "prose"], 1)).toBe(false);
        expect(inside(["``two`` words", "prose"], 1)).toBe(false);
        expect(inside(["- ```inline``` words", "prose"], 1)).toBe(false);
    });
});
