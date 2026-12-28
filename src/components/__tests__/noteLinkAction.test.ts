import { describe, expect, it, vi } from "vitest";
import { MarkdownView, TFile } from "obsidian";
import { rememberCard } from "@/utils/viewUtils";
import { appendNoteLink } from "../noteLinkAction";

function editorView(file: TFile, text = "body") {
    const replaceRange = vi.fn();
    const view = Object.assign(new MarkdownView(), {
        file,
        getMode: () => "source",
        editor: { lastLine: () => 0, getLine: () => text, getValue: () => text, replaceRange },
    });
    return { view, replaceRange };
}

function makeApp(active: unknown, recentView: unknown) {
    const process = vi.fn(async () => undefined);
    const workspace = {
        getActiveViewOfType: vi.fn(() => active),
        getMostRecentLeaf: vi.fn(() => (recentView ? { view: recentView } : null)),
    };
    const app = {
        workspace,
        vault: { process },
        fileManager: { generateMarkdownLink: vi.fn(() => "[[Target]]") },
    };
    return { app: app as never, workspace: workspace as never, process };
}

describe("appendNoteLink from the sidebar (no preferred view)", () => {
    it("writes through the note's editor even though the sidebar leaf is active", async () => {
        const source = new TFile("src.md");
        const { view, replaceRange } = editorView(source);
        const { app, workspace, process } = makeApp(null, view);

        await appendNoteLink(app, workspace, null, source, new TFile("Target.md"));

        expect(replaceRange).toHaveBeenCalledWith("\n[[Target]]\n", { line: 0, ch: 4 });
        expect(process).not.toHaveBeenCalled();
    });

    it("writes through the editor of a canvas card, which may hold text not saved yet", async () => {
        const source = new TFile("src.md");
        const { replaceRange, view } = editorView(source);
        const { app, workspace, process } = makeApp(null, { file: new TFile("board.canvas") });
        const state = workspace as { activeEditor: unknown };
        state.activeEditor = { file: source, editor: view.editor };
        rememberCard(workspace);
        state.activeEditor = null; // the press on Link

        await appendNoteLink(app, workspace, null, source, new TFile("Target.md"));

        expect(replaceRange).toHaveBeenCalledWith("\n[[Target]]\n", { line: 0, ch: 4 });
        expect(process).not.toHaveBeenCalled();
    });

    it("leaves a blank line after a block that would take the link in, in the editor and in the file", async () => {
        const source = new TFile("src.md");
        const { view, replaceRange } = editorView(source, "Text ^said");
        const inEditor = makeApp(null, view);
        await appendNoteLink(inEditor.app, inEditor.workspace, null, source, new TFile("Target.md"));
        expect(replaceRange).toHaveBeenCalledWith("\n\n[[Target]]\n", { line: 0, ch: 10 });

        const inFile = makeApp(null, null);
        await appendNoteLink(inFile.app, inFile.workspace, null, source, new TFile("Target.md"));
        const [, update] = inFile.process.mock.calls[0] as unknown as [TFile, (text: string) => string];
        expect(update("Text ^said\n")).toBe("Text ^said\n\n[[Target]]\n");
    });

    it("rewrites the file when no editor shows the source note", async () => {
        const source = new TFile("src.md");
        const { app, workspace, process } = makeApp(null, null);

        await appendNoteLink(app, workspace, null, source, new TFile("Target.md"));

        expect(process).toHaveBeenCalled();
    });
});
