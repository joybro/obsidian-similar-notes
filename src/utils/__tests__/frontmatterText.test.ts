import { describe, expect, test } from "vitest";
import hostTable from "@/components/__tests__/fixtures/frontmatterHostTable.json";
import { isTextExcluded, splitFrontmatter } from "../frontmatterText";

describe("splitFrontmatter", () => {
    // Recorded from a running Obsidian: the text its metadata cache leaves.
    // The cache skips a byte order mark, which the text reading does not.
    test.each(hostTable.rows.filter((row) => !row.text.startsWith("\uFEFF")).map((row) => [row.name, row] as const))(
        "cuts what the app's own parser marks: %s",
        (_name, row) => {
            const { frontmatter, body } = splitFrontmatter(row.text);
            expect(body).toBe(row.indexed);
            expect(frontmatter !== undefined).toBe(row.indexed !== row.text);
        }
    );
});

describe("isTextExcluded", () => {
    test.each<[string, string, string[], boolean]>([
        ["a matching property", "---\nprivate: true\n---\nx", ["private"], true],
        ["a property set to false", "---\nprivate: false\n---\nx", ["private"], false],
        ["a list value", "---\ntags:\n  - noindex\n---\nx", ["tags: noindex"], true],
        ["the word in the body only", "private: true\nx", ["private"], false],
        ["a byte order mark first", "\uFEFF---\nprivate: true\n---\nx", ["private"], true],
        ["Windows line ends", "---\r\nprivate: true\r\n---\r\nx", ["private"], true],
        ["broken YAML", "---\nprivate: [\n---\nx", ["private"], false],
        ["no rules", "---\nprivate: true\n---\nx", [], false],
    ])("%s", (_name, text, rules, excluded) => {
        expect(isTextExcluded(text, rules)).toBe(excluded);
    });
});
