import { requestUrl, type RequestUrlParam } from "obsidian";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GeminiClient } from "../GeminiClient";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

// The token-counting model can be retired by Google (404 NOT_FOUND). Every
// count then falls back to the local estimate; the client should stop asking
// instead of sending one failing request per count (a note's split counts
// many times).
function countServer(status: number) {
    const mock = vi.mocked(requestUrl);
    mock.mockImplementation((async (_param: RequestUrlParam) => {
        const json =
            status === 200
                ? { totalTokens: 7 }
                : { error: { code: status, message: "models/x is not found", status: "NOT_FOUND" } };
        return { status, headers: {}, arrayBuffer: new ArrayBuffer(0), json, text: JSON.stringify(json) };
    }) as unknown as typeof requestUrl);
    return mock;
}

describe("GeminiClient.countTokens", () => {
    beforeEach(() => {
        vi.mocked(requestUrl).mockReset();
    });

    test("uses the server count when the counting model answers", async () => {
        const mock = countServer(200);
        const client = new GeminiClient("key");
        expect(await client.countTokens("hello world")).toBe(7);
        expect(await client.countTokens("hello world")).toBe(7);
        expect(mock).toHaveBeenCalledTimes(2);
    });

    test("after the counting model is not found, counts are estimated without more requests", async () => {
        const mock = countServer(404);
        const client = new GeminiClient("key");
        const first = await client.countTokens("abcdefgh");
        const second = await client.countTokens("abcdefgh");
        expect(second).toBe(first);
        expect(mock).toHaveBeenCalledTimes(1);
    });

    test("a transient server error does not stop later counts from asking", async () => {
        const mock = countServer(503);
        const client = new GeminiClient("key");
        await client.countTokens("abcdefgh");
        await client.countTokens("abcdefgh");
        expect(mock).toHaveBeenCalledTimes(2);
    });
});
