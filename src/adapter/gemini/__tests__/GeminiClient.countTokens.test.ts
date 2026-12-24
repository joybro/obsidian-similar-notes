import { requestUrl } from "obsidian";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GeminiClient } from "../GeminiClient";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

describe("GeminiClient.countTokens", () => {
    beforeEach(() => {
        vi.mocked(requestUrl).mockReset();
    });

    // The counts decide chunk boundaries: a change here needs a reindex.
    test.each([
        ["mostly ASCII, 4 characters a token", "abcdefghi", 3],
        ["Korean, 1 character a token", "안녕하세요", 5],
        ["exactly 80% ASCII, 1 character a token", "abcdefgh안녕", 10],
        ["empty", "", 0],
    ])("%s", (_name, text, tokens) => {
        expect(new GeminiClient("key").countTokens(text)).toBe(tokens);
    });

    test("sends no request", () => {
        new GeminiClient("key").countTokens("hello world");
        expect(requestUrl).not.toHaveBeenCalled();
    });
});
