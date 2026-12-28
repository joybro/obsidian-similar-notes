import { renderHook, waitFor } from "@testing-library/react";
import { Menu, Platform, type App, type TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { paneFor } from "../openPane";
import { obsidianOpenUrl, useResultRowHandlers } from "../resultRowHandlers";

// What "Copy Obsidian URL" puts on the clipboard. Whatever reads the link
// has to get back the vault name and the note path that went in.
describe("obsidianOpenUrl", () => {
    const read = (uri: string) => {
        const params = new URL(uri).searchParams;
        return { vault: params.get("vault"), file: params.get("file") };
    };

    it("leaves a plain name as it is", () => {
        expect(obsidianOpenUrl("test-vault", "similar2.md")).toBe(
            "obsidian://open?vault=test-vault&file=similar2.md"
        );
    });

    it.each([
        ["an ampersand", "R&D/plan.md"],
        ["a hash", "notes/C# basics.md"],
        ["a percent sign", "100% done.md"],
        ["a plus sign", "a+b.md"],
        ["a question mark and an equals sign", "why?/x=y.md"],
        ["non-Latin letters and spaces", "회의록/12월 계획.md"],
    ])("keeps a note path with %s whole", (_what, path) => {
        expect(read(obsidianOpenUrl("vault", path)).file).toBe(path);
    });

    it("keeps a vault name with spaces and an ampersand whole", () => {
        const uri = obsidianOpenUrl("Work & Life", "note.md");
        expect(read(uri)).toEqual({ vault: "Work & Life", file: "note.md" });
        // No raw space: the link stays one token when pasted into a note.
        expect(uri).not.toContain(" ");
    });
});

// The menu item has to go through obsidianOpenUrl with the note's full path:
// a vault and a path whose encoded form differs from the raw one show it.
describe("result row menu: Copy Obsidian URL", () => {
    it("copies the encoded link with the note's folder", () => {
        type Item = { title?: string; click?: () => void };
        const items: Item[] = [];
        const spy = vi.spyOn(Menu.prototype, "addItem").mockImplementation(function (
            this: Menu,
            cb: (item: never) => void
        ) {
            const item: Item = {};
            const api = {
                setTitle: (t: string) => {
                    item.title = t;
                    return api;
                },
                setIcon: () => api,
                onClick: (fn: () => void) => {
                    item.click = fn;
                    return api;
                },
            };
            cb(api as never);
            items.push(item);
            return this;
        });
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

        const { result } = renderHook(() => useResultRowHandlers({} as App, "Work & Life"));
        result.current.onContextMenu(
            { preventDefault() {}, nativeEvent: {} } as never,
            { path: "R&D/a b.md", name: "a b.md" } as TFile
        );
        items.find((i) => i.title === "Copy Obsidian URL")?.click?.();

        expect(writeText).toHaveBeenCalledWith(
            "obsidian://open?vault=Work%20%26%20Life&file=R%26D%2Fa%20b.md"
        );
        spy.mockRestore();
    });
});

// Obsidian's own links are the measure (obsidian-host-integration spec §9).
describe("result row click: where the note opens", () => {
    it.each([
        ["a plain click", {}, false],
        ["Ctrl", { ctrlKey: true }, "tab"],
        ["Cmd, not this platform's modifier", { metaKey: true }, true],
        ["Ctrl+Alt", { ctrlKey: true, altKey: true }, "split"],
        ["Ctrl+Alt+Shift", { ctrlKey: true, altKey: true, shiftKey: true }, "window"],
        ["Alt alone", { altKey: true }, false],
        ["the middle button", { button: 1 }, "tab"],
    ])("%s", (_what, init, pane) => {
        const openLinkText = vi.fn().mockResolvedValue(undefined);
        const { result } = renderHook(() => useResultRowHandlers({ openLinkText } as never, "vault"));
        result.current.onNoteClick(
            { preventDefault() {}, nativeEvent: new MouseEvent("click", init) } as never,
            { path: "R&D/a b.md" } as TFile
        );
        expect(openLinkText.mock.calls).toEqual([["R&D/a b.md", "", pane]]);
    });

    const TEXT = "# Long\n\nThe similar passage of the note.";
    const pressPassage = (passage: string, read: () => Promise<string>, init = {}) => {
        const openLinkText = vi.fn().mockResolvedValue(undefined);
        const { result } = renderHook(() => useResultRowHandlers({ openLinkText } as never, "vault"));
        result.current.onPassageClick(
            { preventDefault() {}, nativeEvent: new MouseEvent("click", init) } as never,
            { path: "a b.md", vault: { cachedRead: read } } as never,
            passage
        );
        return openLinkText;
    };

    it.each([
        ["at the passage", "The similar passage of the note.", async () => TEXT, { eState: { match: { content: TEXT, matches: [[8, 40]] } } }],
        ["at its top when the passage is gone", "A passage that was taken out.", async () => TEXT, undefined],
        ["at its top when it cannot be read", "The similar passage of the note.", async () => Promise.reject(new Error("gone")), undefined],
    ])("a passage opens the note %s", async (_what, passage, read, state) => {
        const openLinkText = pressPassage(passage, read, { ctrlKey: true });
        await waitFor(() => expect(openLinkText.mock.calls).toEqual([["a b.md", "", "tab", state]]));
    });

    it("on macOS Cmd is the modifier and Ctrl keeps opening a new tab", () => {
        Platform.isMacOS = true;
        try {
            expect(paneFor(new MouseEvent("click", { metaKey: true, altKey: true }))).toBe("split");
            expect(paneFor(new MouseEvent("click", { ctrlKey: true, altKey: true }))).toBe(true);
        } finally {
            Platform.isMacOS = false;
        }
    });
});
