import { beforeEach, describe, expect, test, vi } from "vitest";

const { request, notice } = vi.hoisted(() => ({
    request: vi.fn(),
    notice: vi.fn(),
}));

vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: request,
}));

vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    Notice: notice,
}));

import { GeminiEmbeddingProvider } from "../GeminiEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";
import { isDefaultOpenAIUrl, MissingApiKeyError } from "../missingApiKey";

const embeddingResponse = {
    status: 200,
    text: "",
    json: { data: [{ embedding: [0.1, 0.2, 0.3] }], embedding: { values: [0.1, 0.2, 0.3] } },
};

beforeEach(() => {
    request.mockReset();
    notice.mockReset();
    request.mockResolvedValue(embeddingResponse);
});

function openai(url: string, apiKey?: string) {
    const config = { url, apiKey, model: "text-embedding-3-small" };
    return new OpenAIEmbeddingProvider(config);
}

// A new mobile install starts on OpenAI with no key (panel-empty-states
// spec, needs-api-key): it must not send a request bound to fail with 401
// and show a model load error Notice.
describe("a cloud provider without an API key", () => {
    test.each([
        ["no key", undefined],
        ["an empty key", ""],
        ["a key of spaces", "   "],
    ])("OpenAI at its own URL with %s sends no request and shows no Notice", async (_name, key) => {
        const p = openai("https://api.openai.com/v1", key);
        await expect(p.loadModel("text-embedding-3-small")).rejects.toEqual(
            new MissingApiKeyError("OpenAI")
        );
        expect(request).not.toHaveBeenCalled();
        expect(notice).not.toHaveBeenCalled();
        expect(p.isModelLoaded()).toBe(false);
    });

    test("an OpenAI-compatible server at another URL is loaded without a key, as before", async () => {
        const p = openai("http://localhost:1234/v1", "");
        await expect(p.loadModel("local-embed")).resolves.toMatchObject({
            vectorSize: 3,
        });
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0].url).toBe("http://localhost:1234/v1/embeddings");
    });

    test("OpenAI with a key loads as before", async () => {
        const p = openai("https://api.openai.com/v1", "sk-test");
        await expect(p.loadModel("text-embedding-3-small")).resolves.toMatchObject({
            vectorSize: 3,
        });
        expect(request).toHaveBeenCalledTimes(1);
    });

    test.each([undefined, "", "  "])("Gemini with key %o sends no request and shows no Notice", async (key) => {
        const p = new GeminiEmbeddingProvider({ apiKey: key, model: "gemini-embedding-001" });
        await expect(p.loadModel("gemini-embedding-001")).rejects.toEqual(
            new MissingApiKeyError("Gemini")
        );
        expect(request).not.toHaveBeenCalled();
        expect(notice).not.toHaveBeenCalled();
    });

    test("Gemini with a key sends the test request as before", async () => {
        const p = new GeminiEmbeddingProvider({ apiKey: "g-test", model: "gemini-embedding-001" });
        await p.loadModel("gemini-embedding-001").catch(() => undefined);
        expect(request).toHaveBeenCalledTimes(1);
    });

    test("only OpenAI's own URL counts as the default", () => {
        expect(isDefaultOpenAIUrl(undefined)).toBe(true);
        expect(isDefaultOpenAIUrl("")).toBe(true);
        expect(isDefaultOpenAIUrl("https://api.openai.com/v1/")).toBe(true);
        expect(isDefaultOpenAIUrl("https://openrouter.ai/api/v1")).toBe(false);
        expect(isDefaultOpenAIUrl("http://localhost:1234/v1")).toBe(false);
    });
});

// A search in that state (semantic search, `;;`) reaches the provider with no
// model loaded: it must name the missing key, not "model not loaded".
describe("a search before the key is added", () => {
    test("OpenAI at its own URL reports the missing key", async () => {
        const p = openai("https://api.openai.com/v1", "");
        await expect(p.loadModel("text-embedding-3-small")).rejects.toBeInstanceOf(MissingApiKeyError);
        await expect(p.embedText("query")).rejects.toEqual(new MissingApiKeyError("OpenAI"));
        await expect(p.embedTexts(["a", "b"])).rejects.toEqual(new MissingApiKeyError("OpenAI"));
        expect(request).not.toHaveBeenCalled();
    });

    test("Gemini without a key reports the missing key", async () => {
        const p = new GeminiEmbeddingProvider({ apiKey: "", model: "gemini-embedding-001" });
        await expect(p.embedText("query")).rejects.toEqual(new MissingApiKeyError("Gemini"));
        expect(request).not.toHaveBeenCalled();
    });

    test("a provider with a key and no model loaded still says the model isn't loaded", async () => {
        const p = openai("https://api.openai.com/v1", "sk-test");
        await expect(p.embedText("query")).rejects.toThrow("OpenAI model not loaded");
        const local = openai("http://localhost:1234/v1", "");
        await expect(local.embedText("query")).rejects.toThrow("OpenAI model not loaded");
    });
});
