import type { App, TFile } from "obsidian";
import { describe, expect, test } from "vitest";
import { textAfterLine, VaultNoteRepository } from "../VaultNoteRepository";

const N = "\n";
const R = "\r";

// [name, note text, frontmatterPosition.end.line as a running Obsidian
// (1.15.1) reported it for that text, or null when it found no frontmatter,
// the text indexing must keep]. Obsidian counts a lone \r as a line end.
const SHAPES: Array<[string, string, number | null, string]> = [
    ["plain", `---${N}a: 1${N}---${N}body`, 2, "body"],
    ["lone CR in the frontmatter", `---${N}a: 1${R}b: 2${N}---${N}body`, 3, "body"],
    ["two lone CRs", `---${N}a: 1${R}b: 2${R}c: 3${N}---${N}body${N}more`, 4, `body${N}more`],
    ["CR line ends only", `---${R}a: 1${R}---${R}body`, 2, "body"],
    ["CRLF", `---${R}${N}a: 1${R}${N}---${R}${N}body${R}${N}more`, 2, `body${R}${N}more`],
    ["CR after the closing line", `---${N}a: 1${N}---${R}body`, 2, "body"],
    ["lone CR in the body", `---${N}a: 1${N}---${N}bo${R}dy${N}more`, 2, `bo${R}dy${N}more`],
    ["space after the closing dashes", `---${N}a: 1${N}--- ${N}body`, 2, "body"],
    ["blank line after", `---${N}a: 1${N}---${N}${N}body`, 2, `${N}body`],
    ["no body", `---${N}a: 1${N}---`, 2, ""],
    ["no body, final newline", `---${N}a: 1${N}---${N}`, 2, ""],
    ["empty block (not frontmatter)", `---${N}---${N}body`, null, `---${N}---${N}body`],
    ["non-ASCII", `---${N}t: 가나${R}u: 다${N}---${N}본문`, 3, "본문"],
    ["no frontmatter", "body only", null, "body only"],
];

function repository(text: string, endLine: number | null): VaultNoteRepository {
    const app = {
        vault: { cachedRead: async () => text },
        metadataCache: {
            resolvedLinks: {},
            getFileCache: () =>
                endLine === null ? {} : { frontmatterPosition: { end: { line: endLine } } },
        },
    } as unknown as App;
    return new VaultNoteRepository(app);
}

describe("the note text without frontmatter", () => {
    test.each(SHAPES)("%s", async (_name, text, endLine, expected) => {
        const file = { path: "a.md", basename: "a" } as TFile;
        const note = await repository(text, endLine).findByFile(file, true);
        expect(note.content).toBe(expected);
    });

    test("with frontmatter included the text is read as it is", async () => {
        const text = `---${N}a: 1${R}b: 2${N}---${N}body`;
        const file = { path: "a.md", basename: "a" } as TFile;
        expect((await repository(text, 3).findByFile(file, false)).content).toBe(text);
    });
});

describe("textAfterLine", () => {
    test("a line past the end leaves nothing", () => {
        expect(textAfterLine(`a${N}b`, 5)).toBe("");
    });
});
