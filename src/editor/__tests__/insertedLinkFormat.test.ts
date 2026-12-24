import { insertLinkForNote } from "@/components/semanticSearchActions";
import { SemanticLinkSuggest } from "@/components/SemanticLinkSuggest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import { type App, type Plugin, TFile } from "obsidian";
import { describe, expect, test } from "vitest";
import { registerEditorDropHandler } from "../registerEditorDropHandler";

type Drop = (evt: unknown, editor: unknown, info: unknown) => void;

/** An app with one note to link to, whose link settings can be switched. */
function fakeApp(useMarkdownLinks: boolean) {
    const target = Object.assign(new TFile("ideas/Tea log.md"), { basename: "Tea log", extension: "md" });
    const editor = {
        text: "",
        replaceSelection: (s: string) => void (editor.text += s),
        replaceRange: (s: string) => void (editor.text += s),
        setCursor: () => {},
    };
    const view = { editor, file: new TFile("draft.md"), getMode: () => "source" };
    let drop: Drop = () => {};
    const app = {
        vault: { getAbstractFileByPath: (p: string) => (p === target.path ? target : null) },
        metadataCache: { fileToLinktext: () => "Tea log" },
        fileManager: {
            generateMarkdownLink: (file: TFile, source: string) => {
                expect([file, source]).toEqual([target, "draft.md"]);
                return useMarkdownLinks ? "[Tea log](ideas/Tea%20log.md)" : "[[Tea log]]";
            },
        },
        workspace: {
            getActiveViewOfType: () => view,
            on: (_name: string, handler: Drop) => void (drop = handler),
        },
    } as unknown as App;
    return { app, editor, view, target, drop: (...args: Parameters<Drop>) => drop(...args) };
}

const WAYS: Record<string, (f: ReturnType<typeof fakeApp>) => void> = {
    "a dragged result": (f) => {
        registerEditorDropHandler({ app: f.app, registerEvent: () => {} } as unknown as Plugin);
        const evt = {
            defaultPrevented: false,
            preventDefault: () => {},
            dataTransfer: { getData: () => `[[${f.target.path}]]` },
        };
        f.drop(evt, f.editor, { file: f.view.file });
    },
    "a picked link suggestion": (f) => {
        const suggest = Object.create(SemanticLinkSuggest.prototype) as SemanticLinkSuggest;
        const at = { line: 0, ch: 0 };
        Object.assign(suggest, { app: f.app, context: { editor: f.editor, file: f.view.file, start: at, end: at } });
        suggest.selectSuggestion(new SimilarNote("Tea log", f.target.path, 0.9, "", ""), {} as KeyboardEvent);
    },
    "Alt+Enter in semantic search": (f) => {
        expect(insertLinkForNote(f.app, f.target.path)).toBe(true);
    },
};

describe.each(Object.entries(WAYS))("%s", (_name, insert) => {
    test("writes a Markdown link with wikilinks turned off", () => {
        const f = fakeApp(true);
        insert(f);
        expect(f.editor.text.trimEnd()).toBe("[Tea log](ideas/Tea%20log.md)");
    });

    test("writes a wikilink with wikilinks on", () => {
        const f = fakeApp(false);
        insert(f);
        expect(f.editor.text.trimEnd()).toBe("[[Tea log]]");
    });
});

test("a dropped text that names no note is left to Obsidian", () => {
    const f = fakeApp(true);
    registerEditorDropHandler({ app: f.app, registerEvent: () => {} } as unknown as Plugin);
    let prevented = false;
    const evt = {
        defaultPrevented: false,
        preventDefault: () => (prevented = true),
        dataTransfer: { getData: () => "[[ideas]]" },
    };
    f.drop(evt, f.editor, { file: f.view.file });
    expect([f.editor.text, prevented]).toEqual(["", false]);
});
