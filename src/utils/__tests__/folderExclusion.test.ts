import { describe, expect, test } from "vitest";
import { filterMarkdownFiles, followRename, shouldExcludeFile, isValidGlobPattern } from "../folderExclusion";
import type { TFile } from "obsidian";

// Helper to create mock TFile
const createMockFile = (path: string): TFile => ({
    path,
    name: path.split("/").pop() || "",
    extension: path.split(".").pop() || "",
    stat: { mtime: 0, ctime: 0, size: 0 },
    basename: "",
    parent: null,
    vault: null as unknown as TFile["vault"],
});

describe("folderExclusion", () => {
    describe("shouldExcludeFile", () => {
        test("should exclude files matching simple folder pattern", () => {
            const patterns = ["Templates/"];
            expect(shouldExcludeFile("Templates/Daily.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Templates/Weekly/Review.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Notes/Daily.md", patterns)).toBe(false);
        });

        test("should exclude files matching wildcard patterns", () => {
            const patterns = ["*.tmp", "*.bak"];
            expect(shouldExcludeFile("file.tmp", patterns)).toBe(true);
            expect(shouldExcludeFile("backup.bak", patterns)).toBe(true);
            expect(shouldExcludeFile("note.md", patterns)).toBe(false);
        });

        test("should exclude files matching double wildcard patterns", () => {
            const patterns = ["**/drafts/*"];
            expect(shouldExcludeFile("drafts/note.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Projects/drafts/idea.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Projects/notes/idea.md", patterns)).toBe(false);
        });

        test("should handle multiple patterns", () => {
            const patterns = ["Templates/", "Archive/", "*.tmp"];
            expect(shouldExcludeFile("Templates/Daily.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Archive/2023/note.md", patterns)).toBe(true);
            expect(shouldExcludeFile("temp.tmp", patterns)).toBe(true);
            expect(shouldExcludeFile("Notes/important.md", patterns)).toBe(false);
        });

        test("matches a folder whose name has parentheses literally", () => {
            const patterns = ["Archive (2023)/"];
            expect(shouldExcludeFile("Archive (2023)/note.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Archive 2023/note.md", patterns)).toBe(false);
        });

        test("keeps already escaped parentheses working", () => {
            const patterns = ["Archive \\(2023\\)/"];
            expect(shouldExcludeFile("Archive (2023)/note.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Archive 2023/note.md", patterns)).toBe(false);
        });

        test("keeps extglob groups working", () => {
            const patterns = ["**/*.@(excalidraw|canvas).md"];
            expect(shouldExcludeFile("a/b.excalidraw.md", patterns)).toBe(true);
            expect(shouldExcludeFile("a/b.md", patterns)).toBe(false);
        });

        test("keeps bare alternation groups working", () => {
            const patterns = ["(Daily|Work)/", "Notes/(a|b)/**"];
            expect(shouldExcludeFile("Daily/a.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Work/sub/a.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Notes/b/x.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Home/a.md", patterns)).toBe(false);
            expect(shouldExcludeFile("Notes/c/x.md", patterns)).toBe(false);
        });

        test("reads each parenthesis pair on its own", () => {
            const inside = ["(Work (old)|Daily)/"];
            expect(shouldExcludeFile("Work (old)/x.md", inside)).toBe(true);
            expect(shouldExcludeFile("Daily/x.md", inside)).toBe(true);
            expect(shouldExcludeFile("Work old/x.md", inside)).toBe(false);

            const beside = ["Archive (2023)/(Daily|Work)/"];
            expect(shouldExcludeFile("Archive (2023)/Work/x.md", beside)).toBe(true);
            expect(shouldExcludeFile("Archive 2023/Work/x.md", beside)).toBe(false);

            const nested = ["((a|b)|c)/", "@(d|(e|f))/"];
            for (const folder of ["a", "b", "c", "d", "e", "f"]) {
                expect(shouldExcludeFile(`${folder}/x.md`, nested)).toBe(true);
            }
        });

        test("keeps regex groups working", () => {
            expect(shouldExcludeFile("Daily/a.md", ["(?!Work)*/"])).toBe(true);
            expect(shouldExcludeFile("Work/a.md", ["(?!Work)*/"])).toBe(false);
            expect(shouldExcludeFile("Daily/a.md", ["(?:Daily)/"])).toBe(true);
            // "?" as a wildcard inside a literal pair is not a regex group
            expect(shouldExcludeFile("Archive (2023)/a.md", ["Archive (????)/"])).toBe(true);
        });

        test("matches an unpaired parenthesis literally", () => {
            expect(shouldExcludeFile("a) list/x.md", ["a) list/"])).toBe(true);
            expect(shouldExcludeFile("(draft/x.md", ["(draft/"])).toBe(true);
        });

        test("matches an escaped bar in parentheses literally", () => {
            const patterns = ["(Daily\\|Work)/"];
            expect(shouldExcludeFile("(Daily|Work)/x.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Daily/x.md", patterns)).toBe(false);
        });

        test.each([
            "[2024-01] Work", "[A.B]", "[[Wiki]]", "{a,b}", "Work {1..3}", "a|b", "@(home)",
        ])("excludes the folder named %s, whatever its characters mean in a glob", (folder) => {
            for (const pattern of [folder, `${folder}/`, `/${folder}/`]) {
                expect(shouldExcludeFile(`${folder}/x.md`, [pattern])).toBe(true);
                expect(shouldExcludeFile(`${folder}/sub/x.md`, [pattern])).toBe(true);
                expect(shouldExcludeFile(`Work/${folder}/x.md`, [pattern])).toBe(false);
            }
        });

        test("a folder typed without its slash is that folder and no other", () => {
            const patterns = ["Private"];
            expect(shouldExcludeFile("Private/a.md", patterns)).toBe(true);
            expect(shouldExcludeFile("Private notes/a.md", patterns)).toBe(false);
            expect(shouldExcludeFile("Private.md", patterns)).toBe(false);
            expect(shouldExcludeFile("Work/Private/a.md", patterns)).toBe(false);
        });

        test("excludes the one note named, whatever its characters mean in a glob", () => {
            const patterns = ["Work/Plan (v1) [2-3].md"];
            expect(shouldExcludeFile("Work/Plan (v1) [2-3].md", patterns)).toBe(true);
            expect(shouldExcludeFile("Work/Plan (v1) [2-4].md", patterns)).toBe(false);
        });

        test("a leading slash is the top of the vault", () => {
            expect(shouldExcludeFile("Private/a.md", ["/Private/"])).toBe(true);
            expect(shouldExcludeFile("Work/a.md", ["/Work/*"])).toBe(true);
            expect(shouldExcludeFile("Work/a.md", ["/"])).toBe(false);
        });

        test("matches a name in either Unicode form", () => {
            for (const name of ["개인", "Übung"]) {
                const [composed, split] = [name.normalize("NFC"), name.normalize("NFD")];
                expect(composed).not.toBe(split);
                expect(shouldExcludeFile(`${composed}/a.md`, [`${split}/`])).toBe(true);
                expect(shouldExcludeFile(`${split}/a.md`, [`${composed}/`])).toBe(true);
                expect(shouldExcludeFile(`x/${split}/a.md`, [`**/${composed}/*`])).toBe(true);
            }
        });

        test("wildcards still match what they did", () => {
            expect(shouldExcludeFile("b/x.md", ["[a-c]/"])).toBe(true);
            expect(shouldExcludeFile("Work/x.md", ["*"])).toBe(false);
            expect(shouldExcludeFile("Work/x.md", ["!Work/"])).toBe(false);
            expect(shouldExcludeFile("Home/x.md", ["!Work/"])).toBe(true);
        });

        test("should handle empty patterns array", () => {
            expect(shouldExcludeFile("any/file.md", [])).toBe(false);
        });

        test("should handle question mark wildcard", () => {
            const patterns = ["note?.md"];
            expect(shouldExcludeFile("note1.md", patterns)).toBe(true);
            expect(shouldExcludeFile("noteA.md", patterns)).toBe(true);
            expect(shouldExcludeFile("note10.md", patterns)).toBe(false);
            expect(shouldExcludeFile("note.md", patterns)).toBe(false); // ? means exactly one char
            expect(shouldExcludeFile("notes.md", patterns)).toBe(true); // matches note + s
        });
    });

    describe("filterMarkdownFiles", () => {
        test("should filter files based on patterns", () => {
            const files = [
                createMockFile("Templates/Daily.md"),
                createMockFile("Archive/old.md"),
                createMockFile("Notes/important.md"),
                createMockFile("temp.tmp"),
            ];
            const patterns = ["Templates/", "Archive/", "*.tmp"];
            const filtered = filterMarkdownFiles(files, patterns);
            expect(filtered).toHaveLength(1);
            expect(filtered[0].path).toBe("Notes/important.md");
        });

        test("should return all files when no patterns", () => {
            const files = [
                createMockFile("file1.md"),
                createMockFile("file2.md"),
            ];
            const filtered = filterMarkdownFiles(files, []);
            expect(filtered).toHaveLength(2);
        });
    });

    describe("isValidGlobPattern", () => {
        test("should validate correct patterns", () => {
            expect(isValidGlobPattern("*.md")).toBe(true);
            expect(isValidGlobPattern("**/*.js")).toBe(true);
            expect(isValidGlobPattern("folder/")).toBe(true);
            expect(isValidGlobPattern("file?.txt")).toBe(true);
            expect(isValidGlobPattern("!important.md")).toBe(true);
        });

        test("should handle picomatch validation", () => {
            // picomatch is very permissive, most patterns are valid
            expect(isValidGlobPattern("*.md")).toBe(true);
            expect(isValidGlobPattern("[")).toBe(true); // Valid in picomatch
            expect(isValidGlobPattern("**a**")).toBe(true); // Valid in picomatch
            expect(isValidGlobPattern("[abc]")).toBe(true);
            expect(isValidGlobPattern("**/test/**")).toBe(true);
            // Testing if our validation function works correctly
            // (picomatch rarely throws errors, so it's hard to find invalid patterns)
        });
    });
});

describe("followRename", () => {
    test.each([
        ["a folder", ["Private/"], "Private", "Personal", "Personal/"],
        ["a folder without the slash", ["Private"], "Private", "Personal", "Personal"],
        ["a rule from the top of the vault", ["/Private/"], "Private", "Personal", "Personal/"],
        ["a folder moved into another", ["Private/"], "Private", "Work/Private", "Work/Private/"],
        ["a parent folder", ["Areas/Private/"], "Areas", "Zones", "Zones/Private/"],
        ["a file", ["diary.md"], "diary.md", "journal.md", "journal.md"],
        ["a wildcard under the folder", ["Private/**"], "Private", "Personal", "Personal/**"],
        ["a name with glob characters", ["Work/"], "Work", "[2024-01] Work", "[2024-01] Work/"],
        ["a name with an exclamation mark first", ["Inbox/"], "Inbox", "!Inbox", "\\!Inbox/"],
        ["a name stored decomposed", ["\u00dcbung/"], "U\u0308bung", "Personal", "Personal/"],
    ])("%s keeps its rule and gets one more", (_name, patterns, from, to, added) => {
        expect(followRename(patterns, from, to)).toEqual([...patterns, added]);
    });

    test.each([
        ["Work/", "Work", "[2024-01] Work"], ["Work/**", "Work", "[2024-01] Work"], ["Work/**", "Work", "a{b}*"],
        ["Work/", "Work", "!Work"], ["Work/**", "Work", "!Work"], ["Work/*", "Work", "Old (2023)"],
    ])("%s renamed from %s to %s excludes its notes there, and nothing else", (pattern, from, to) => {
        const patterns = followRename([pattern], from, to);
        expect(shouldExcludeFile(`${to}/n.md`, patterns)).toBe(true);
        expect(shouldExcludeFile("other.md", patterns)).toBe(false);
        expect(shouldExcludeFile("2 Work/n.md", patterns)).toBe(false);
    });

    test.each(["Archive/", "Archive/*", "Archive/*/*"])("a place that %s excludes gets the rule too", (part) => {
        const patterns = followRename(["Private/", part], "Private", "Archive/Private");
        expect(patterns).toEqual(["Private/", part, "Archive/Private/"]);
    });

    test.each([
        ["a folder no rule names", ["Private/"], "Work", "Job"],
        ["a folder whose name only begins the same", ["Private/"], "Priv", "P"],
        ["a note taken out of an excluded folder", ["Private/"], "Private/a.md", "a.md"],
        ["a folder taken out of an excluded folder", ["Private/"], "Private/Sub", "Sub"],
        ["a wildcard that only happens to match", ["**/Private/"], "Private", "Personal"],
        ["a name that has its rule already", ["Private/", "Personal/"], "Private", "Personal"],
    ])("adds nothing for %s", (_name, patterns, from, to) => {
        expect(followRename(patterns, from, to)).toBe(patterns);
    });

    test.each([
        ["a folder", "Private/", "Private", "/n.md"],
        ["a file", "diary.md", "diary.md", ""],
    ])("%s moved into an excluded folder and out again stays excluded", (_name, rule, name, note) => {
        const inside = followRename([rule, "Archive/"], name, `Archive/${name}`);
        const outside = followRename(inside, `Archive/${name}`, `Work/${name}`);
        expect(shouldExcludeFile(`Work/${name}${note}`, outside)).toBe(true);
        expect(shouldExcludeFile("Work/other.md", outside)).toBe(false);
    });
});
