import type { App, TFile } from "obsidian";
import { describe, expect, test } from "vitest";
import { VaultNoteRepository } from "../VaultNoteRepository";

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
    ["byte order mark first", `\uFEFF---${N}a: 1${N}---${N}body`, 2, "body"],
    ["byte order mark, no frontmatter", "\uFEFFbody", null, "\uFEFFbody"],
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

    // The entry Obsidian made from the text before the last write.
    test.each<[string, string, number | null, string]>([
        ["a block was added", `---${N}client: ACME${N}---${N}Green tea`, null, "Green tea"],
        ["the block grew", `---${N}a: 1${N}client: ACME${N}phone: 1${N}---${N}Green tea`, 2, "Green tea"],
        ["the block was removed", `one${N}two${N}three${N}four`, 2, `one${N}two${N}three${N}four`],
    ])("is cut from the text itself when the cache is older: %s", async (_name, text, endLine, expected) => {
        const file = { path: "a.md", basename: "a" } as TFile;
        expect((await repository(text, endLine).findByFile(file, true)).content).toBe(expected);
    });

    test("with frontmatter included the text is read as it is", async () => {
        const text = `---${N}a: 1${R}b: 2${N}---${N}body`;
        const file = { path: "a.md", basename: "a" } as TFile;
        expect((await repository(text, 3).findByFile(file, false)).content).toBe(text);
    });
});

describe("onLinksResolved", () => {
    test("tells the links of each note Obsidian resolves, until stopped", () => {
        const listeners = new Map<object, [string, (file: { path: string }) => void]>();
        const resolvedLinks: Record<string, Record<string, number>> = { "a.md": { "b.md": 2, "c.md": 1 } };
        const app = {
            metadataCache: {
                resolvedLinks,
                on: (event: string, listener: (file: { path: string }) => void) => {
                    const ref = {};
                    listeners.set(ref, [event, listener]);
                    return ref;
                },
                offref: (ref: object) => listeners.delete(ref),
            },
        } as unknown as App;
        const resolve = (path: string) => listeners.forEach(([event, listener]) => {
            if (event === "resolve") listener({ path });
        });
        const heard: Array<[string, string[]]> = [];
        const stop = new VaultNoteRepository(app).onLinksResolved((path, linked) => heard.push([path, linked]));
        resolve("a.md");
        resolve("none.md");
        expect(heard).toEqual([["a.md", ["b.md", "c.md"]], ["none.md", []]]);
        stop();
        expect(listeners.size).toBe(0);
    });
});
