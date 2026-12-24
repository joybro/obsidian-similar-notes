import { describe, it, expect, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => ({
    Keymap: (await importOriginal<typeof import("obsidian")>()).Keymap,
    MarkdownView: class MarkdownView {},
    Notice: vi.fn(),
    TFile: class TFile {
        path: string;
        basename: string;
        constructor(path = "") {
            this.path = path;
            this.basename = path.replace(/\.md$/, "");
        }
    },
}));

import { MarkdownView, Notice, TFile } from "obsidian";
import {
    sanitizeFileName,
    createNoteFromQuery,
    insertLinkForNote,
    resolveNoteLink,
    handleSemanticSearchKey,
    type SearchKeyContext,
} from "../semanticSearchActions";

describe("sanitizeFileName (spec item 2)", () => {
    it("replaces filesystem/Obsidian-illegal characters with spaces and collapses them", () => {
        expect(sanitizeFileName('a/b:c*d?"e<f>g|h')).toBe("a b c d e f g h");
    });

    it("trims and collapses surrounding/duplicate whitespace", () => {
        expect(sanitizeFileName("  hello   world  ")).toBe("hello world");
    });

    it("returns an empty string for whitespace-only or illegal-only input", () => {
        expect(sanitizeFileName("   ")).toBe("");
        expect(sanitizeFileName("///")).toBe("");
    });
});

function makeApp(overrides = {}) {
    return {
        workspace: {
            getActiveFile: vi.fn(() => new TFile("src.md")),
            openLinkText: vi.fn(async () => undefined),
        },
        vault: {
            getAbstractFileByPath: vi.fn(() => null),
            create: vi.fn(async (path: string) => new TFile(path)),
        },
        fileManager: {
            getNewFileParent: vi.fn(() => ({ path: "Notes" })),
        },
        ...overrides,
    } as never;
}

describe("createNoteFromQuery (spec item 2)", () => {
    it("says why when the note cannot be created and keeps the modal open", async () => {
        const app = makeApp({
            vault: {
                getAbstractFileByPath: vi.fn(() => null),
                create: vi.fn(async () => {
                    throw new Error("ENAMETOOLONG: name too long");
                }),
            },
        });
        vi.mocked(Notice).mockClear();

        const created = await createNoteFromQuery(app, "a long query");

        expect(created).toBe(false);
        expect(vi.mocked(Notice)).toHaveBeenCalledWith(
            "Similar Notes: could not create a long query.md: ENAMETOOLONG: name too long"
        );
        expect(
            (app as { workspace: { openLinkText: ReturnType<typeof vi.fn> } }).workspace
                .openLinkText
        ).not.toHaveBeenCalled();
    });

    it("creates a note named after the sanitized query in the default new-note folder and opens it", async () => {
        const app = makeApp();
        const created = await createNoteFromQuery(app, "my new idea");

        expect(created).toBe(true);
        expect(
            (app as { vault: { create: ReturnType<typeof vi.fn> } }).vault.create
        ).toHaveBeenCalledWith("Notes/my new idea.md", "");
        expect(
            (app as { workspace: { openLinkText: ReturnType<typeof vi.fn> } }).workspace
                .openLinkText
        ).toHaveBeenCalledWith("Notes/my new idea.md", "src.md", false);
    });

    it("creates and opens the note at the vault root when the new-note folder is the root", async () => {
        // Obsidian's root folder has path "/": a "//name.md" path is created as
        // "name.md" but cannot be opened by that link, so Obsidian made a second
        // empty "name 1.md" and opened it instead.
        const app = makeApp({
            fileManager: { getNewFileParent: vi.fn(() => ({ path: "/" })) },
        });
        const created = await createNoteFromQuery(app, "my new idea");

        expect(created).toBe(true);
        expect(
            (app as { vault: { create: ReturnType<typeof vi.fn> } }).vault.create
        ).toHaveBeenCalledWith("my new idea.md", "");
        expect(
            (app as { workspace: { openLinkText: ReturnType<typeof vi.fn> } }).workspace
                .openLinkText
        ).toHaveBeenCalledWith("my new idea.md", "src.md", false);
    });

    it("opens an existing note at the vault root instead of failing on the clash", async () => {
        const getAbstractFileByPath = vi.fn((p: string) =>
            p === "dup.md" ? new TFile("dup.md") : null
        );
        const app = makeApp({
            vault: { getAbstractFileByPath, create: vi.fn() },
            fileManager: { getNewFileParent: vi.fn(() => ({ path: "/" })) },
        });
        const created = await createNoteFromQuery(app, "dup");

        expect(created).toBe(true);
        expect(
            (app as { vault: { create: ReturnType<typeof vi.fn> } }).vault.create
        ).not.toHaveBeenCalled();
        expect(
            (app as { workspace: { openLinkText: ReturnType<typeof vi.fn> } }).workspace
                .openLinkText
        ).toHaveBeenCalledWith("dup.md", "src.md", false);
    });

    it("is a no-op for an empty/illegal-only query", async () => {
        const app = makeApp();
        const created = await createNoteFromQuery(app, "   ");

        expect(created).toBe(false);
        expect(
            (app as { vault: { create: ReturnType<typeof vi.fn> } }).vault.create
        ).not.toHaveBeenCalled();
    });

    it("opens the existing note instead of creating a duplicate", async () => {
        const app = makeApp({
            vault: {
                getAbstractFileByPath: vi.fn(() => new TFile("Notes/dup.md")),
                create: vi.fn(),
            },
        });
        const created = await createNoteFromQuery(app, "dup");

        expect(created).toBe(true);
        expect(
            (app as { vault: { create: ReturnType<typeof vi.fn> } }).vault.create
        ).not.toHaveBeenCalled();
        expect(
            (app as { workspace: { openLinkText: ReturnType<typeof vi.fn> } }).workspace
                .openLinkText
        ).toHaveBeenCalledWith("Notes/dup.md", "src.md", false);
    });
});

function makeEditorApp(view: unknown, recentLeaf: unknown = null) {
    return {
        workspace: {
            getActiveViewOfType: vi.fn(() => view),
            getMostRecentLeaf: vi.fn(() => recentLeaf),
        },
        vault: { getAbstractFileByPath: vi.fn((p: string) => new TFile(p)) },
        fileManager: { generateMarkdownLink: vi.fn(() => "[[Target]]") },
    } as never;
}

describe("insertLinkForNote (spec item 3)", () => {
    it("inserts [[link]] with a trailing space at the cursor and returns true", () => {
        const replaceSelection = vi.fn();
        const app = makeEditorApp({
            editor: { replaceSelection },
            file: { path: "src.md" },
            getMode: () => "source",
        });

        const inserted = insertLinkForNote(app, "Target.md");

        expect(inserted).toBe(true);
        expect(replaceSelection).toHaveBeenCalledWith("[[Target]] ");
    });

    it("returns false when there is no active markdown editor", () => {
        const app = makeEditorApp(null);
        expect(insertLinkForNote(app, "Target.md")).toBe(false);
    });

    it("falls back to the most recent main-area editor when a sidebar view is active", () => {
        // Clicking the sidebar's Semantic search button makes the sidebar leaf active,
        // so getActiveViewOfType(MarkdownView) is null while the note editor still exists.
        const replaceSelection = vi.fn();
        const recent = Object.assign(new MarkdownView(), {
            editor: { replaceSelection },
            file: { path: "src.md" },
            getMode: () => "source",
        });
        const app = makeEditorApp(null, { view: recent });

        expect(insertLinkForNote(app, "Target.md")).toBe(true);
        expect(replaceSelection).toHaveBeenCalledWith("[[Target]] ");
    });

    it("returns false and leaves the note untouched when the target note is in reading view", () => {
        // In reading view Obsidian keeps the hidden editor and its last cursor:
        // writing there would change the note where the user cannot see it.
        const replaceSelection = vi.fn();
        const app = makeEditorApp({
            editor: { replaceSelection },
            file: { path: "src.md" },
            getMode: () => "preview",
        });

        expect(insertLinkForNote(app, "Target.md")).toBe(false);
        expect(replaceSelection).not.toHaveBeenCalled();
    });

    it("returns false when the most recent main-area leaf is not a markdown editor", () => {
        const app = makeEditorApp(null, { view: { editor: { replaceSelection: vi.fn() } } });
        expect(insertLinkForNote(app, "Target.md")).toBe(false);
    });
});

// Keep MarkdownView import referenced (the helper passes it to getActiveViewOfType).
void MarkdownView;

function makeCtx(overrides: Partial<SearchKeyContext> = {}): SearchKeyContext {
    return {
        resultCount: 1,
        moveSelection: vi.fn(),
        open: vi.fn(),
        insertLink: vi.fn(),
        createNote: vi.fn(),
        close: vi.fn(),
        ...overrides,
    };
}

function keyEvent(
    key: string,
    mods: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}
) {
    return {
        key,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        preventDefault: vi.fn(),
        ...mods,
    };
}

describe("handleSemanticSearchKey (spec item 1)", () => {
    it("maps Shift+Enter to createNote (even with no results)", () => {
        const ctx = makeCtx({ resultCount: 0 });
        handleSemanticSearchKey(keyEvent("Enter", { shiftKey: true }), ctx);
        expect(ctx.createNote).toHaveBeenCalledTimes(1);
        expect(ctx.open).not.toHaveBeenCalled();
    });

    it("maps Alt+Enter to insertLink when there are results", () => {
        const ctx = makeCtx();
        handleSemanticSearchKey(keyEvent("Enter", { altKey: true }), ctx);
        expect(ctx.insertLink).toHaveBeenCalledTimes(1);
        expect(ctx.open).not.toHaveBeenCalled();
    });

    it("maps plain Enter to open and Mod+Enter to open-in-new-tab", () => {
        const ctx = makeCtx();
        handleSemanticSearchKey(keyEvent("Enter"), ctx);
        expect(ctx.open).toHaveBeenCalledWith(false);

        handleSemanticSearchKey(keyEvent("Enter", { metaKey: true }), ctx);
        expect(ctx.open).toHaveBeenLastCalledWith(true);

        handleSemanticSearchKey(keyEvent("Enter", { ctrlKey: true }), ctx);
        expect(ctx.open).toHaveBeenLastCalledWith("tab");
    });

    it("does not open or insert when there are no results", () => {
        const ctx = makeCtx({ resultCount: 0 });
        handleSemanticSearchKey(keyEvent("Enter", { altKey: true }), ctx);
        handleSemanticSearchKey(keyEvent("Enter", { ctrlKey: true, altKey: true }), ctx);
        handleSemanticSearchKey(keyEvent("Enter"), ctx);
        expect(ctx.insertLink).not.toHaveBeenCalled();
        expect(ctx.open).not.toHaveBeenCalled();
    });

    it("maps arrows to moveSelection and Escape to close", () => {
        const ctx = makeCtx();
        handleSemanticSearchKey(keyEvent("ArrowDown"), ctx);
        expect(ctx.moveSelection).toHaveBeenCalledWith(1);
        handleSemanticSearchKey(keyEvent("ArrowUp"), ctx);
        expect(ctx.moveSelection).toHaveBeenCalledWith(-1);
        handleSemanticSearchKey(keyEvent("Escape"), ctx);
        expect(ctx.close).toHaveBeenCalledTimes(1);
    });
});

describe("resolveNoteLink (spec item: shared link helper)", () => {
    function appFor(file: unknown) {
        return {
            vault: { getAbstractFileByPath: vi.fn(() => file) },
            fileManager: { generateMarkdownLink: vi.fn(() => "[[Target]]") },
        } as never;
    }

    it("returns the link Obsidian writes for an existing file", () => {
        expect(resolveNoteLink(appFor(new TFile("Target.md")), "Target.md", "src.md")).toBe(
            "[[Target]]"
        );
    });

    it("returns null when the path is not a TFile", () => {
        expect(resolveNoteLink(appFor(null), "missing.md", "src.md")).toBeNull();
    });
});
