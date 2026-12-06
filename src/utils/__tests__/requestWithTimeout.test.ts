import { requestUrl, type RequestUrlResponse } from "obsidian";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OllamaClient } from "@/adapter/ollama/OllamaClient";
import { OpenAIClient } from "@/adapter/openai/OpenAIClient";
import { GeminiClient } from "@/adapter/gemini/GeminiClient";
import {
    PROVIDER_REQUEST_TIMEOUT_MS,
    ProviderRequestTimeoutError,
    requestUrlWithTimeout,
} from "../requestWithTimeout";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

// A server that accepted the connection but never answers: requestUrl's
// promise never settles (measured in a running desktop app, > 5 minutes).
function stallForever() {
    vi.mocked(requestUrl).mockImplementation(
        () => new Promise<RequestUrlResponse>(() => {}) as ReturnType<typeof requestUrl>
    );
}

function answer(json: unknown, status = 200) {
    vi.mocked(requestUrl).mockResolvedValue({
        status,
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
        json,
        text: JSON.stringify(json),
    });
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(requestUrl).mockReset();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("requestUrlWithTimeout", () => {
    test("rejects with ProviderRequestTimeoutError when the server never answers", async () => {
        stallForever();
        const p = requestUrlWithTimeout({ url: "http://localhost:11434/api/embed" });
        const outcome = p.then(
            () => "resolved",
            (e: unknown) => e
        );

        await vi.advanceTimersByTimeAsync(PROVIDER_REQUEST_TIMEOUT_MS - 1);
        let settled = false;
        void outcome.then(() => (settled = true));
        await Promise.resolve();
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        const error = await outcome;
        expect(error).toBeInstanceOf(ProviderRequestTimeoutError);
        expect((error as Error).message).toContain("http://localhost:11434/api/embed");
    });

    test("leaves the query string (which may hold an API key) out of the message", async () => {
        stallForever();
        const p = requestUrlWithTimeout({ url: "https://example.test/v1/models/m:embed?key=SECRET" }, 1000);
        const outcome = p.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000);
        const error = (await outcome) as Error;
        expect(error.message).toContain("https://example.test/v1/models/m:embed");
        expect(error.message).not.toContain("SECRET");
    });

    test("passes an answer through and clears its timer", async () => {
        answer({ ok: true });
        const response = await requestUrlWithTimeout({ url: "http://x/" });
        expect(response.json).toEqual({ ok: true });
        expect(vi.getTimerCount()).toBe(0);
    });

    test("passes a requestUrl rejection through unchanged and clears its timer", async () => {
        const refused = new Error("net::ERR_CONNECTION_REFUSED");
        vi.mocked(requestUrl).mockRejectedValue(refused);
        await expect(requestUrlWithTimeout({ url: "http://x/" })).rejects.toBe(refused);
        expect(vi.getTimerCount()).toBe(0);
    });
});

// The provider clients are what the indexing queue awaits: each must turn a
// stalled server into a rejection instead of waiting forever (spec §4.8).
describe("provider clients fail on a stalled server instead of waiting forever", () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ["Ollama", () => new OllamaClient("http://localhost:11434").generateEmbeddings("m", ["a", "b"])],
        ["OpenAI", () => new OpenAIClient("https://api.example.test/v1", "k").embedTexts("m", ["a", "b"])],
        ["Gemini", () => new GeminiClient("k").embedTexts("m", ["a", "b"])],
    ];

    test.each(cases)("%s batch embedding", async (_name, run) => {
        stallForever();
        const outcome = run().then(
            () => "resolved",
            (e: unknown) => e
        );
        await vi.advanceTimersByTimeAsync(PROVIDER_REQUEST_TIMEOUT_MS);
        const error = await outcome;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain("timed out");
    });
});
