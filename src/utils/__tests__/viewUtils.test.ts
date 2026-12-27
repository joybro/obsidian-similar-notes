import { describe, expect, it, vi } from "vitest";
import { MarkdownView } from "obsidian";
import { createActiveFileMockView, canEndWithLink, getTargetEditor, getTargetMarkdownView, isNoteInUse, rememberCard } from "../viewUtils";

function markdownView(path: string) {
    return Object.assign(new MarkdownView(), { file: { path } });
}

function makeWorkspace(active: unknown, recentView: unknown) {
    return {
        getActiveViewOfType: vi.fn(() => active),
        getMostRecentLeaf: vi.fn(() => (recentView ? { view: recentView } : null)),
        getActiveFile: vi.fn((): unknown => null),
    };
}

function makeApp(active: unknown, recentView: unknown) {
    return { workspace: makeWorkspace(active, recentView) } as never;
}

describe("getTargetMarkdownView", () => {
    it("returns the active markdown view", () => {
        const active = markdownView("a.md");
        expect(getTargetMarkdownView(makeWorkspace(active, markdownView("b.md")))).toBe(active);
    });

    it("falls back to the most recent main-area markdown view when a sidebar leaf is active", () => {
        const recent = markdownView("b.md");
        expect(getTargetMarkdownView(makeWorkspace(null, recent))).toBe(recent);
    });

    it("returns null when the most recent main-area leaf is not a markdown view", () => {
        expect(getTargetMarkdownView(makeWorkspace(null, { file: { path: "c.canvas" } }))).toBeNull();
        expect(getTargetMarkdownView(makeWorkspace(null, null))).toBeNull();
    });
});

describe("createActiveFileMockView", () => {
    it("reports the note of the most recent editor while the sidebar itself is active", () => {
        const mock = createActiveFileMockView(makeApp(null, markdownView("b.md")));
        expect(mock.file).toEqual({ path: "b.md" });
    });
});

describe("a note in a canvas card", () => {
    const CANVAS = { file: { path: "board.canvas" } };
    const editor = { replaceSelection: vi.fn() };
    /** A canvas in front whose card is being edited; `press` is what a click in the sidebar does to Obsidian's state. */
    function onCard(card: Record<string, unknown> | null) {
        const workspace = {
            ...makeWorkspace(null, CANVAS),
            activeEditor: card,
            getActiveFile: () => (workspace.activeEditor as { file?: unknown } | null)?.file ?? CANVAS.file,
        };
        rememberCard(workspace as never);
        return {
            workspace: workspace as never,
            shown: () => createActiveFileMockView({ workspace } as never).file,
            press: () => { workspace.activeEditor = null; },
            open: (active: unknown, info: Record<string, unknown> | null) => {
                workspace.getMostRecentLeaf.mockReturnValue({ view: active });
                workspace.activeEditor = info;
                rememberCard(workspace as never);
            },
        };
    }

    it("is the note the sidebar shows and links go into, also after a click in the sidebar", () => {
        const t = onCard({ file: { path: "tea.md" }, editor });
        for (const act of [() => undefined, t.press]) {
            act();
            expect(t.shown()).toEqual({ path: "tea.md" });
            expect(getTargetEditor(t.workspace)).toEqual({ file: { path: "tea.md" }, editor });
            expect(isNoteInUse(t.workspace, "tea.md")).toBe(true);
            expect(isNoteInUse(t.workspace, "lion.md")).toBe(false);
        }
    });

    it("that is only selected has a list, but no editor", () => {
        const t = onCard({ file: { path: "tea.md" } });
        expect(t.shown()).toEqual({ path: "tea.md" });
        expect(getTargetEditor(t.workspace)).toBeNull();
    });

    it("is left when the canvas itself, or a card of plain text, is what the user went to", () => {
        const t = onCard({ file: { path: "tea.md" }, editor });
        t.open(CANVAS, null);
        expect(t.shown()).toBeNull();
        t.open(CANVAS, { file: null, editor });
        expect(t.shown()).toBeNull();
        expect(getTargetEditor(t.workspace)).toBeNull();
    });

    it("gives way to a note opened in a tab, and does not come back after it", () => {
        const t = onCard({ file: { path: "tea.md" }, editor });
        const main = markdownView("main.md");
        t.open(main, main as never);
        expect(t.shown()).toEqual({ path: "main.md" });
        t.open(CANVAS, null);
        expect(t.shown()).toBeNull();
    });

    it("does not take over from a note tab in front (an editor in a popover)", () => {
        const t = onCard(null);
        t.open(markdownView("main.md"), { file: { path: "popover.md" }, editor });
        expect(t.shown()).toEqual({ path: "main.md" });
    });

    it("is not what a note tab was: that one is over when something else is in front", () => {
        const t = onCard(null);
        const main = Object.assign(markdownView("main.md"), { containerEl: document.body });
        t.open(main, main as never);
        t.workspace["getMostRecentLeaf" as never] = (() => ({ view: {} })) as never;
        expect(t.shown()).toBeNull();
    });

    it("is over when its canvas is off the screen: that editor drops what is written", () => {
        const frame = document.createElement("iframe");
        document.body.appendChild(frame);
        const containerEl = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement("div"));
        const t = onCard({ file: { path: "tea.md" }, editor, containerEl });
        t.press();
        expect(t.shown()).toEqual({ path: "tea.md" });
        frame.remove();
        expect(t.shown()).toBeNull();
        expect(getTargetEditor(t.workspace)).toBeNull();
        const removed = onCard({ file: { path: "tea.md" }, editor, containerEl: document.createElement("div") });
        expect(removed.shown()).toBeNull();
    });
});

describe("a note in the view of another plugin", () => {
    it("is shown in the sidebar, but gets no link at its end; other files are not shown", () => {
        const workspace = makeWorkspace(null, {});
        const shown = () => createActiveFileMockView({ workspace } as never).file;
        workspace.getActiveFile.mockReturnValue({ path: "board.md", extension: "md" });
        expect(shown()).toMatchObject({ path: "board.md" });
        expect(canEndWithLink(workspace as never)).toBe(false);
        expect(getTargetEditor(workspace as never)).toBeNull();
        workspace.getActiveFile.mockReturnValue({ path: "a.pdf", extension: "pdf" });
        expect(shown()).toBeNull();
        expect(canEndWithLink(makeWorkspace(markdownView("a.md"), null) as never)).toBe(true);
    });
});
