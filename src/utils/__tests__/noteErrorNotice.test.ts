import { beforeEach, describe, expect, test, vi } from "vitest";

const notices = vi.hoisted(() => [] as string[]);

vi.mock("obsidian", () => ({
    Notice: class {
        constructor(message: string) {
            notices.push(message);
        }
    },
}));

import { showNoteErrorNotice, throttledNoticeManager } from "../errorHandling";

describe("showNoteErrorNotice", () => {
    beforeEach(() => {
        notices.length = 0;
        throttledNoticeManager.reset();
    });

    test("the same failure on many notes shows one Notice, not one per note", () => {
        // A provider that refuses every request fails each note with the same
        // error; one Notice per note would cover a large vault in Notices.
        const error = new Error("Failed to generate embeddings: 400");
        for (const path of ["a.md", "b.md", "folder/c.md", "d.md"]) {
            showNoteErrorNotice(path, error);
        }
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain("Failed to process 'a.md'");
    });

    test("a different failure still gets its own Notice", () => {
        showNoteErrorNotice("a.md", new Error("Failed to generate embeddings: 400"));
        showNoteErrorNotice("b.md", new Error("Request timed out"));
        expect(notices).toHaveLength(2);
    });

    test("the same note failing again right away is still shown once", () => {
        const error = new Error("Failed to generate embeddings: 400");
        showNoteErrorNotice("a.md", error);
        showNoteErrorNotice("a.md", error);
        expect(notices).toHaveLength(1);
    });
});
