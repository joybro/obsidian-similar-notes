import { renderHook } from "@testing-library/react";
import { Menu, type App, type TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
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
