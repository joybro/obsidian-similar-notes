import { describe, expect, it } from "vitest";
import { shouldExcludeByFrontmatter } from "../frontmatterExclusion";

describe("Bare key rule: exists and not false/null (frontmatter-exclusion spec §1)", () => {
    it("excludes when the property exists with a truthy value", () => {
        expect(
            shouldExcludeByFrontmatter({ noindex: true }, ["noindex"])
        ).toBe(true);
    });

    it("does not exclude when the property is absent", () => {
        expect(shouldExcludeByFrontmatter({ other: 1 }, ["noindex"])).toBe(
            false
        );
    });

    it("does not exclude when the property is false", () => {
        expect(
            shouldExcludeByFrontmatter({ noindex: false }, ["noindex"])
        ).toBe(false);
    });

    it("does not exclude when the property is null", () => {
        expect(
            shouldExcludeByFrontmatter({ noindex: null }, ["noindex"])
        ).toBe(false);
    });

    it("handles missing frontmatter", () => {
        expect(shouldExcludeByFrontmatter(undefined, ["noindex"])).toBe(false);
    });
});

describe("key: value rule: scalar equality as strings (frontmatter-exclusion spec §1)", () => {
    it("matches a string value", () => {
        expect(
            shouldExcludeByFrontmatter({ status: "draft" }, ["status: draft"])
        ).toBe(true);
    });

    it("matches boolean false against rule value 'false'", () => {
        expect(
            shouldExcludeByFrontmatter({ embed: false }, ["embed: false"])
        ).toBe(true);
    });

    it("does not match a different value", () => {
        expect(
            shouldExcludeByFrontmatter({ embed: true }, ["embed: false"])
        ).toBe(false);
    });

    it("matches a number value as string", () => {
        expect(
            shouldExcludeByFrontmatter({ priority: 3 }, ["priority: 3"])
        ).toBe(true);
    });

    it("splits on the first colon only, so values containing ':' work", () => {
        expect(
            shouldExcludeByFrontmatter({ source: "a:b" }, ["source: a:b"])
        ).toBe(true);
    });
});

describe("key: value rule: list containment (frontmatter-exclusion spec §1)", () => {
    it("matches when the list contains the value", () => {
        expect(
            shouldExcludeByFrontmatter(
                { categories: ["[[Work]]", "[[Private]]"] },
                ["categories: [[Private]]"]
            )
        ).toBe(true);
    });

    it("does not match when the list lacks the value", () => {
        expect(
            shouldExcludeByFrontmatter({ categories: ["[[Work]]"] }, [
                "categories: [[Private]]",
            ])
        ).toBe(false);
    });
});

describe("Quoted rule values are unwrapped (frontmatter-exclusion spec §1)", () => {
    it("matches a rule value wrapped in double quotes", () => {
        expect(
            shouldExcludeByFrontmatter({ categories: ["[[Private]]"] }, [
                'categories: "[[Private]]"',
            ])
        ).toBe(true);
    });
});

describe("tags normalization: leading # stripped, case-insensitive (frontmatter-exclusion spec §1)", () => {
    it("matches a frontmatter tag written with a leading #", () => {
        expect(
            shouldExcludeByFrontmatter({ tags: ["#NoIndex"] }, [
                "tags: noindex",
            ])
        ).toBe(true);
    });

    it("matches the singular 'tag' key", () => {
        expect(
            shouldExcludeByFrontmatter({ tag: "noindex" }, ["tag: noindex"])
        ).toBe(true);
    });

    it("does not normalize # for non-tag keys", () => {
        expect(
            shouldExcludeByFrontmatter({ topic: "#noindex" }, [
                "topic: noindex",
            ])
        ).toBe(false);
    });
});

describe("Rule list handling (frontmatter-exclusion spec §1)", () => {
    it("excludes when any rule matches", () => {
        expect(
            shouldExcludeByFrontmatter({ tags: ["noindex"] }, [
                "embed: false",
                "tags: noindex",
            ])
        ).toBe(true);
    });

    it("ignores blank rule lines", () => {
        expect(shouldExcludeByFrontmatter({ a: 1 }, ["", "  "])).toBe(false);
    });

    it("returns false with no rules", () => {
        expect(shouldExcludeByFrontmatter({ noindex: true }, [])).toBe(false);
    });
});

describe("property names match whatever their case, as in Obsidian (frontmatter-exclusion spec §1)", () => {
    it.each<[string, Record<string, unknown>, string, boolean]>([
        ["a tag property", { Tags: "noindex" }, "tags: noindex", true],
        ["a tag list", { TAGS: ["work", "NoIndex"] }, "tags: noindex", true],
        ["a tag rule in capitals", { tags: ["#NoIndex"] }, "Tags: noindex", true],
        ["a tag with a space around it", { tags: ["noindex "] }, "tags: noindex", true],
        ["a bare key", { Private: true }, "private", true],
        ["a bare key opted out", { Private: false }, "private", false],
        ["a bare key left empty", { Private: null }, "private", false],
        ["a key and value", { Status: "draft" }, "status: draft", true],
        ["both spellings, one opted out", { private: false, Private: true }, "private", true],
        ["another value: its case still counts", { Status: "Draft" }, "status: draft", false],
        ["a name that only ends in tags", { hashtags: "NoIndex" }, "hashtags: noindex", false],
        ["a longer name", { privately: true }, "private", false],
        ["a name every object has", {}, "constructor", false],
    ])("%s", (_name, frontmatter, rule, excluded) => {
        expect(shouldExcludeByFrontmatter(frontmatter, [rule])).toBe(excluded);
    });
});

describe("one visible text in two Unicode forms (frontmatter-exclusion spec §1)", () => {
    const [composed, split] = ["비공개".normalize("NFC"), "비공개".normalize("NFD")];
    it.each<[string, Record<string, unknown>, string]>([
        ["a tag", { tags: [split] }, `tags: ${composed}`],
        ["a tag rule", { tags: [composed] }, `tags: ${split}`],
        ["a value", { status: split }, `status: ${composed}`],
        ["a property name", { [split]: true }, composed],
        ["a property name in the rule", { [composed]: true }, split],
    ])("%s", (_name, frontmatter, rule) => {
        expect(composed).not.toBe(split);
        expect(shouldExcludeByFrontmatter(frontmatter, [rule])).toBe(true);
    });
});
