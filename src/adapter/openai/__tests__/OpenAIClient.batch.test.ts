import { requestUrl, type RequestUrlParam } from "obsidian";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { OPENAI_MAX_BATCH_INPUTS, OpenAIClient } from "../OpenAIClient";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

// Fake /embeddings server with OpenAI's documented request limits: at most
// 2048 inputs, and at most 300,000 tokens summed across inputs (approximated
// here as chars/4). See docs/cloud-embedding-batch-cap-spec.md.
function fakeOpenAIServer() {
    const mock = vi.mocked(requestUrl);
    mock.mockImplementation((async (param: RequestUrlParam) => {
        const body = JSON.parse(param.body as string) as { input: string[] };
        const tokens = body.input.reduce((s, t) => s + Math.ceil(t.length / 4), 0);
        if (body.input.length > 2048 || tokens > 300_000) {
            const text = '{"error":{"message":"Requested 350000 tokens, max 300000 tokens per request","type":"max_tokens_per_request"}}';
            return { status: 400, headers: {}, arrayBuffer: new ArrayBuffer(0), json: JSON.parse(text), text };
        }
        const json = {
            object: "list",
            model: "text-embedding-3-small",
            // Out of order on purpose: the client sorts by index.
            data: body.input
                .map((t, index) => ({ object: "embedding", index, embedding: [Number(t.split(" ")[1])] }))
                .reverse(),
            usage: { prompt_tokens: tokens, total_tokens: tokens },
        };
        return { status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0), json, text: JSON.stringify(json) };
    }) as unknown as typeof requestUrl);
    return mock;
}

// Each chunk ~512 tokens (2048 ASCII chars), the semantic chunk size.
const bigChunks = (n: number) =>
    Array.from({ length: n }, (_, i) => `chunk ${i} ${"x".repeat(2040)}`);

describe("OpenAIClient.embedTexts — per-request batch cap", () => {
    // Braces matter: a function returned from beforeEach runs as teardown.
    beforeEach(() => {
        vi.mocked(requestUrl).mockReset();
    });

    test("the cap keeps 512-token chunks well under the 300k-token request limit", () => {
        expect(OPENAI_MAX_BATCH_INPUTS * 512).toBeLessThanOrEqual(300_000 / 2);
    });

    test("a note whose chunks sum past 300k tokens is embedded, in order, with usage summed", async () => {
        const mock = fakeOpenAIServer();
        const client = new OpenAIClient("https://api.openai.com/v1", "key");

        // 700 x ~512 tokens ≈ 358k tokens in one request would be rejected.
        const result = await client.embedTexts("text-embedding-3-small", bigChunks(700));

        expect(result.embeddings.map((e) => e[0])).toEqual(
            Array.from({ length: 700 }, (_, i) => i)
        );
        expect(mock.mock.calls.length).toBeGreaterThan(1);
        const expectedTokens = bigChunks(700).reduce((s, t) => s + Math.ceil(t.length / 4), 0);
        expect(result.usage).toEqual({ prompt_tokens: expectedTokens, total_tokens: expectedTokens });
    });

    test("a small note stays one request", async () => {
        const mock = fakeOpenAIServer();
        const client = new OpenAIClient("https://api.openai.com/v1", "key");

        const result = await client.embedTexts("text-embedding-3-small", bigChunks(5));

        expect(result.embeddings).toHaveLength(5);
        expect(mock).toHaveBeenCalledTimes(1);
    });

    test("no usage reported by the server stays undefined", async () => {
        const mock = fakeOpenAIServer();
        const base = mock.getMockImplementation();
        mock.mockImplementation((async (param: RequestUrlParam) => {
            const r = (await base?.(param)) as { json: { usage?: unknown } };
            delete r.json.usage;
            return r;
        }) as unknown as typeof requestUrl);
        const client = new OpenAIClient("http://localhost:1234/v1");

        const result = await client.embedTexts("local-model", bigChunks(600));

        expect(result.usage).toBeUndefined();
        expect(result.embeddings).toHaveLength(600);
    });
});
