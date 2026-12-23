import { Platform } from "obsidian";
import { afterEach, describe, expect, test } from "vitest";
import { emptyStateText, offersOpenSettings, type EmptyReason } from "../emptyStateText";

// Phones and tablets have no status bar (Obsidian's addStatusBarItem), so the
// line must not send the user to the Retry in its menu.
describe("a rate or usage limit on a phone", () => {
    afterEach(() => {
        Platform.isMobile = false;
    });
    const limit = (over: object) =>
        ({ kind: "limit-reached", limit: "usage", server: "OpenAI", scope: "load", ...over }) as EmptyReason;

    test.each([
        [{}, "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then restart Obsidian."],
        [{ limit: "rate" }, "OpenAI's rate limit was reached. Wait a moment, then restart Obsidian."],
        [{ scope: "note" }, "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then reopen the note."],
    ])("%o", (over, text) => {
        Platform.isMobile = true;
        expect(emptyStateText(limit(over))).toBe(text);
    });

    test("no Open settings button: Settings holds nothing to fix", () => {
        expect(offersOpenSettings(limit({}))).toBe(false);
        expect(offersOpenSettings(limit({ scope: "note" }))).toBe(false);
    });
});
