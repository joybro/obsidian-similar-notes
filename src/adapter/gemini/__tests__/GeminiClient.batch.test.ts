import { requestUrl, type RequestUrlParam } from "obsidian";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GEMINI_MAX_BATCH_REQUESTS, GeminiClient } from "../GeminiClient";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

// Fake batchEmbedContents server. Gemini rejects a batch of more than 100
// requests with 400 INVALID_ARGUMENT ("at most 100 requests can be in one
// batch"); see docs/cloud-embedding-batch-cap-spec.md. Each returned vector
// encodes the text's number so order can be checked after re-assembly.
function fakeGeminiServer() {
    const mock = vi.mocked(requestUrl);
    mock.mockImplementation((async (param: RequestUrlParam) => {
        const body = JSON.parse(param.body as string) as {
            requests: Array<{ content: { parts: Array<{ text: string }> } }>;
        };
        if (body.requests.length > 100) {
            const text =
                '{"error":{"code":400,"message":"* BatchEmbedContentsRequest.requests: at most 100 requests can be in one batch\\n","status":"INVALID_ARGUMENT"}}';
            return { status: 400, headers: {}, arrayBuffer: new ArrayBuffer(0), json: JSON.parse(text), text };
        }
        const json = {
            embeddings: body.requests.map((r) => ({
                values: [Number(r.content.parts[0].text.replace("chunk ", ""))],
            })),
        };
        return { status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0), json, text: JSON.stringify(json) };
    }) as unknown as typeof requestUrl);
    return mock;
}

const texts = (n: number) => Array.from({ length: n }, (_, i) => `chunk ${i}`);

describe("GeminiClient.embedTexts — per-request batch cap", () => {
    // Braces matter: a function returned from beforeEach runs as teardown.
    beforeEach(() => {
        vi.mocked(requestUrl).mockReset();
    });

    test("the cap is Gemini's 100-request limit", () => {
        expect(GEMINI_MAX_BATCH_REQUESTS).toBe(100);
    });

    test("a note with more than 100 chunks is embedded, in order", async () => {
        const mock = fakeGeminiServer();
        const client = new GeminiClient("key");

        const result = await client.embedTexts("gemini-embedding-001", texts(250));

        expect(result.embeddings.map((e) => e[0])).toEqual(
            Array.from({ length: 250 }, (_, i) => i)
        );
        // 100 + 100 + 50
        expect(mock).toHaveBeenCalledTimes(3);
    });

    test("exactly 100 chunks stays one request", async () => {
        const mock = fakeGeminiServer();
        const client = new GeminiClient("key");

        const result = await client.embedTexts("gemini-embedding-001", texts(100));

        expect(result.embeddings).toHaveLength(100);
        expect(mock).toHaveBeenCalledTimes(1);
    });

    test("a failing sub-batch fails the whole call (no partial result)", async () => {
        const mock = fakeGeminiServer();
        const base = mock.getMockImplementation();
        let calls = 0;
        mock.mockImplementation((async (param: RequestUrlParam) => {
            calls++;
            if (calls === 2) {
                return { status: 500, headers: {}, arrayBuffer: new ArrayBuffer(0), json: {}, text: "boom" };
            }
            return base?.(param);
        }) as unknown as typeof requestUrl);
        const client = new GeminiClient("key");

        await expect(
            client.embedTexts("gemini-embedding-001", texts(150))
        ).rejects.toThrow(/500/);
    });
});
