import { describe, expect, test } from "vitest";
import { unmatchedFrontmatterRules, unmatchedPathPatterns } from "../unmatchedRules";

const PATHS = ["/", "Private", "Private/a.md", "Files", "Files/x.png", "[2024-01] Work", "[2024-01] Work/b.md", "c.md", "\u00dcbung"];
const unmatched = (...patterns: string[]) => unmatchedPathPatterns(patterns, PATHS, ["Templates/"]);

describe("unmatchedPathPatterns", () => {
    test.each(["Private/", "Private", "/Private/", "[2024-01] Work/", "**/*.png", "Private/**", "!Private/", "c.md", "U\u0308bung/"])("%s names something", (pattern) => {
        expect(unmatched(pattern)).toEqual([]);
    });

    test("a folder without notes is named", () => {
        expect(unmatched("Files/")).toEqual([]);
    });

    test("names the ones that match nothing, in their order", () => {
        expect(unmatched("Gone/", "Private/", "private/", "Priv")).toEqual(["Gone/", "private/", "Priv"]);
    });

    test("says nothing of the patterns every vault starts with, or of hidden folders", () => {
        expect(unmatched("Templates/", ".trash/", "/.git/")).toEqual([]);
    });
});

test("unmatchedFrontmatterRules names the rules no note's properties match", () => {
    const notes = [{ tags: ["private/health"] }, { draft: true, embed: false }];
    expect(unmatchedFrontmatterRules(["#private", "tags: work", "draft", "noindex", "embed: false", "embed"], notes)).toEqual(["tags: work", "noindex", "embed"]);
    expect(unmatchedFrontmatterRules(["noindex"], [])).toEqual(["noindex"]);
});
