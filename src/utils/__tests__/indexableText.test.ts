import { describe, expect, test, vi } from "vitest";
import { applyExclusionPatternLists, applyExclusionPatterns } from "../indexableText";

describe("applyExclusionPatterns — canonical indexable-text transformation (indexable-text-hash-spec, #51)", () => {
    test("applies each pattern with gm flags in order", () => {
        expect(
            applyExclusionPatterns("keep\nsecret: hidden\nkeep2", [
                "^secret:.*$",
            ])
        ).toBe("keep\n\nkeep2");
    });

    test("returns content unchanged with no patterns", () => {
        expect(applyExclusionPatterns("abc", [])).toBe("abc");
    });

    test("skips an invalid pattern but still applies the rest (indexing and preview must agree)", () => {
        const onInvalid = vi.fn();
        const result = applyExclusionPatterns(
            "aaa bbb",
            ["[invalid", "bbb"],
            onInvalid
        );
        expect(result).toBe("aaa ");
        expect(onInvalid).toHaveBeenCalledTimes(1);
        expect(onInvalid.mock.calls[0][0]).toBe("[invalid");
    });
});

describe("applyExclusionPatternLists: text hidden by any list (frontmatter-exclusion spec §2)", () => {
    const NOTE = "keep\nsecret: 4242\ndraft line\n%%\ninner note\n%%\nend";

    test.each([
        ["a label widened to its line", ["secret:"], ["secret:.*"], "keep\n\ndraft line\n%%\ninner note\n%%\nend"],
        ["a marker widened to its block", ["%%"], ["%%[\\s\\S]*?%%"], "keep\nsecret: 4242\ndraft line\n\nend"],
        ["a line pattern cut short", ["^secret:.*$"], ["^sec"], "keep\n\ndraft line\n%%\ninner note\n%%\nend"],
        ["overlapping matches", ["keep\\nsec"], ["secret: 42"], "42\ndraft line\n%%\ninner note\n%%\nend"],
        ["one of them empty", ["^draft.*$"], [], "keep\nsecret: 4242\n\n%%\ninner note\n%%\nend"],
        ["one of them half typed", ["^draft.*$"], ["("], "keep\nsecret: 4242\n\n%%\ninner note\n%%\nend"],
    ])("%s", (_, before, typed, expected) => {
        expect(applyExclusionPatternLists(NOTE, [before, typed])).toBe(expected);
        expect(applyExclusionPatternLists(NOTE, [typed, before])).toBe(expected);
    });

    test("within a list, a pattern sees what the ones before it left, as when it is applied alone", () => {
        const lists = [
            ["b", "ac"], // "ac" only matches once "b" is gone
            ["", "x*", "^", "$"], // empty matches
            ["."],
            ["\\uDE00"], // half of an emoji
            ["(", "a+", "^c?\\n"],
        ];
        for (const content of ["abc abc\nac", "", "\n\n", "a😀b\nxxc\n", "aaab\nc\nabcabc"]) {
            for (const list of lists) {
                expect(applyExclusionPatternLists(content, [list, []])).toBe(applyExclusionPatterns(content, list));
            }
        }
    });

    test("one list is applied as it is, none hides nothing", () => {
        expect(applyExclusionPatternLists(NOTE, [["^draft.*$"]])).toBe(applyExclusionPatterns(NOTE, ["^draft.*$"]));
        expect(applyExclusionPatternLists(NOTE, [])).toBe(NOTE);
    });
});
