import { describe, expect, it } from "vitest";
import { obsidianOpenUrl } from "../resultRowHandlers";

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
