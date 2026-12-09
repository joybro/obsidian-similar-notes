import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Each Notice keeps its current text; setMessage replaces it.
const notices = vi.hoisted(() => [] as { text: string }[]);

vi.mock("obsidian", () => ({
    Notice: class {
        private entry: { text: string };
        constructor(message: string) {
            this.entry = { text: message };
            notices.push(this.entry);
        }
        setMessage(message: string) {
            this.entry.text = message;
            return this;
        }
    },
}));

import {
    describeIndexFailure,
    noteFailureNotices,
    showNoteErrorNotice,
} from "../errorHandling";

// What an OpenAI-compatible server answers to a model it doesn't know.
const RAW_400 = new Error(
    'Failed to generate embeddings: 400. {"error":{"message":"model \\"nope\\" not supported","type":"invalid_request_error","param":null,"code":null}}'
);

describe("showNoteErrorNotice", () => {
    beforeEach(() => {
        notices.length = 0;
        noteFailureNotices.reset();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-09T05:00:00Z"));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test("one failing note is named, with a reason that has no raw response", () => {
        showNoteErrorNotice("folder/a.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
        ]);
    });

    test("the same failure on four notes is one Notice that counts them", () => {
        for (const path of ["a.md", "b.md", "folder/c.md", "d.md"]) {
            showNoteErrorNotice(path, RAW_400);
            vi.advanceTimersByTime(100);
        }
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Couldn't index 4 notes: HTTP 400. Check the model in Settings.",
        ]);
        expect(notices[0].text).not.toContain("{");
    });

    test("a different failure still gets its own Notice", () => {
        showNoteErrorNotice("a.md", RAW_400);
        showNoteErrorNotice("b.md", new Error("Request timed out"));
        expect(notices).toHaveLength(2);
    });

    test("the same note failing again right away is not counted twice", () => {
        showNoteErrorNotice("a.md", RAW_400);
        showNoteErrorNotice("a.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
        ]);
    });

    test("notes failing after the Notice closed are counted in the next one after the cooldown", () => {
        showNoteErrorNotice("a.md", RAW_400);
        vi.advanceTimersByTime(10_000); // Notice closed, cooldown still on
        showNoteErrorNotice("b.md", RAW_400);
        showNoteErrorNotice("c.md", RAW_400);
        expect(notices).toHaveLength(1);
        expect(notices[0].text).toContain("'a.md'");

        vi.advanceTimersByTime(60_000);
        showNoteErrorNotice("d.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
            "Similar Notes: Couldn't index 3 notes: HTTP 400. Check the model in Settings.",
        ]);
    });
});

describe("describeIndexFailure", () => {
    test("a known pattern gives its sentence", () => {
        expect(describeIndexFailure(new Error("Failed to fetch"))).toBe(
            "Network error - check your internet connection"
        );
    });

    test("a known status gives the search failure cause", () => {
        expect(
            describeIndexFailure(
                new Error('Failed to generate embeddings: 401. {"error":{}}')
            )
        ).toBe(
            "the provider couldn't authenticate the request. Check your API key in settings."
        );
    });

    test("an unknown failure points to the model settings", () => {
        expect(describeIndexFailure(new Error("something odd"))).toBe(
            "Check the model in Settings."
        );
    });
});
