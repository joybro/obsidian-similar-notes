import { describe, expect, it } from "vitest";
import { previewIndexedText } from "../regexpExclusionTester";

// The tester's result box is labelled "content that will be indexed", so it
// has to go through the same steps as indexing: frontmatter first (unless
// the user includes it), then the exclusion patterns.
describe("previewIndexedText", () => {
    const NOTE = "---\ntags: [a]\n---\nBody line\nTODO: later\n";

    it("drops the frontmatter when frontmatter is not indexed", () => {
        const { text } = previewIndexedText(NOTE, {
            includeFrontmatter: false,
            excludeRegexPatterns: [],
        });
        expect(text).toBe("Body line\nTODO: later\n");
    });

    it("keeps the frontmatter when the user includes it in the index", () => {
        const { text } = previewIndexedText(NOTE, {
            includeFrontmatter: true,
            excludeRegexPatterns: [],
        });
        expect(text).toBe(NOTE);
    });

    it("applies the patterns to what is left after the frontmatter", () => {
        const { text } = previewIndexedText(NOTE, {
            includeFrontmatter: false,
            excludeRegexPatterns: ["^TODO:.*$"],
        });
        expect(text).toBe("Body line\n\n");
    });

    it("leaves text without frontmatter as it is", () => {
        const sample = "Body\n---\nnot: frontmatter\n---\n";
        const { text } = previewIndexedText(sample, {
            includeFrontmatter: false,
            excludeRegexPatterns: [],
        });
        expect(text).toBe(sample);
    });

    it("keeps a blank line that follows the frontmatter, as indexing does", () => {
        const { text } = previewIndexedText("---\na: 1\n---\n\nBody", {
            includeFrontmatter: false,
            excludeRegexPatterns: [],
        });
        expect(text).toBe("\nBody");
    });

    // What Obsidian's own metadata parser (the one indexing reads) leaves for
    // each shape, read from a running Obsidian. Written out, not derived.
    it.each([
        ["a plain block", "---\na: 1\n---\nbody", "body"],
        ["a block with no body", "---\na: 1\n---", ""],
        ["a block not at the very start", "\n---\na: 1\n---\nbody", "\n---\na: 1\n---\nbody"],
        ["an empty block", "---\n---\nbody", "---\n---\nbody"],
        ["a space after the opening fence", "--- \na: 1\n---\nbody", "--- \na: 1\n---\nbody"],
        ["a space after the closing fence", "---\na: 1\n--- \nbody", "body"],
        ["Windows line endings", "---\r\na: 1\r\n---\r\nbody", "body"],
        ["a block that is never closed", "---\na: 1\nbody", "---\na: 1\nbody"],
        ["four dashes", "----\na: 1\n---\nbody", "----\na: 1\n---\nbody"],
        ["a rule later in the text", "title\n---\na: 1\n---\nbody", "title\n---\na: 1\n---\nbody"],
    ])("treats %s as Obsidian does", (_what, input, expected) => {
        const { text } = previewIndexedText(input, {
            includeFrontmatter: false,
            excludeRegexPatterns: [],
        });
        expect(text).toBe(expected);
    });

    it("reports an invalid pattern and applies the rest", () => {
        const { text, errors } = previewIndexedText("keep drop", {
            includeFrontmatter: false,
            excludeRegexPatterns: ["(", "drop"],
        });
        expect(text).toBe("keep ");
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('Skipped invalid RegExp "("');
    });
});
