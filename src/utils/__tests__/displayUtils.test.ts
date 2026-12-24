import { TFile } from "obsidian";
import { describe, expect, test } from "vitest";
import { getNoteDisplayText } from "../displayUtils";

type Mode = "title" | "path" | "smart";

// Rows are [path, text the row would show], as the views pass them.
const show = (mode: Mode, rows: [string, string][]) => {
    const titles = rows.map(([, title]) => title);
    return rows.map(([path, title]) =>
        getNoteDisplayText(new TFile(path), title, { noteDisplayMode: mode }, titles)
    );
};

describe("getNoteDisplayText (title-property spec §3)", () => {
    test("Smart shows the path of rows that would read the same", () => {
        expect(
            show("smart", [
                ["z/202412150931.md", "Weekly review"],
                ["z/202412220930.md", "Weekly review"],
                ["z/202501010900.md", "Plans"],
            ])
        ).toEqual(["z/202412150931", "z/202412220930", "Plans"]);
    });

    test("Smart keeps different titles of files with the same name", () => {
        expect(
            show("smart", [
                ["a/index.md", "Garden"],
                ["b/index.md", "Kitchen"],
            ])
        ).toEqual(["Garden", "Kitchen"]);
    });

    test("Smart shows the path when a title equals another note's file name", () => {
        expect(
            show("smart", [
                ["z/1.md", "Plans"],
                ["Plans.md", "Plans"],
            ])
        ).toEqual(["z/1", "Plans"]);
    });

    test("Smart compares titles as they look, whatever Unicode form they are stored in", () => {
        const title = "여행 é";
        expect(title.normalize("NFD")).not.toBe(title.normalize("NFC"));
        expect(
            show("smart", [
                ["z/1.md", title.normalize("NFC")],
                ["z/2.md", title.normalize("NFD")],
            ])
        ).toEqual(["z/1", "z/2"]);
    });

    test("Title only and Full path do not look at the other rows", () => {
        const rows: [string, string][] = [
            ["z/1.md", "Same"],
            ["z/2.md", "Same"],
        ];
        expect(show("title", rows)).toEqual(["Same", "Same"]);
        expect(show("path", rows)).toEqual(["z/1.md", "z/2.md"]);
    });
});
