import { describe, expect, test, vi } from "vitest";
import { requestUrlWithTimeout } from "@/utils/requestWithTimeout";

import {
    BATCH_PAYLOAD_BUDGET_BYTES,
    batchTextsByPayload,
    capMaxTokensToContext,
    CONTEXT_SAFETY_FACTOR,
    OllamaEmbeddingProvider,
} from "../OllamaEmbeddingProvider";

vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: vi.fn(),
}));

// countTokens is a pure estimate (no loaded model / no network), so we can
// construct the provider with a dummy config and call it directly.
function makeProvider() {
    return new OllamaEmbeddingProvider({
        url: "http://localhost:11434",
        model: "test",
    });
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const embedBody = (model: string, input: string[]) =>
    utf8Bytes(JSON.stringify({ model, input, truncate: true }));

// #46-B: the old estimate was chars/3.5, which assumes ~3.5 ASCII chars per
// token. Hangul/CJK take 3 UTF-8 bytes per character and tokenize to ~1-2
// tokens each, so chars/3.5 undercounted them ~5x — chunks blew past the model
// context and Ollama rejected them ("input length exceeds the context").
// The estimate is now byte-based, which is far more script-stable (bytes/token
// varies ~1.3x across scripts vs chars/token's ~4x) and also bounds the ~8KB
// payload limit.
describe("OllamaEmbeddingProvider.countTokens — byte-based estimate (#46-B)", () => {
    test("counts by UTF-8 byte length, not character count", async () => {
        const p = makeProvider();
        // ASCII: 1 byte/char.
        expect(await p.countTokens("hello world")).toBe(
            Math.ceil(utf8Bytes("hello world") / 2)
        );
        // Hangul: 3 bytes/char.
        expect(await p.countTokens("안녕하세요")).toBe(
            Math.ceil(utf8Bytes("안녕하세요") / 2)
        );
    });

    test("counts Hangul/CJK far higher than equal-character-count ASCII", async () => {
        const p = makeProvider();
        const korean = "안녕하세요"; // 5 chars, 15 bytes
        const english = "hello"; // 5 chars, 5 bytes
        expect(await p.countTokens(korean)).toBeGreaterThan(
            await p.countTokens(english)
        );
        // And never undercounts Hangul below ~1 token per character (the
        // undercount that let oversized chunks reach Ollama).
        expect(await p.countTokens(korean)).toBeGreaterThanOrEqual(korean.length);
    });

    test("sums mixed-script content by bytes", async () => {
        const p = makeProvider();
        const mixed = "안녕 hi"; // 6 + 1 + 2 = 9 bytes
        expect(await p.countTokens(mixed)).toBe(Math.ceil(utf8Bytes(mixed) / 2));
    });
});

// #46: even byte-based counting (#46-B) undercounts token-dense content (tables,
// numbers, code, paths), so chunks sized at the model's full context still
// overflowed it. The chunk size is now also capped at a conservative fraction of
// the model's *real* context length (from /api/show), so truncation (the
// truncate:true backstop) rarely has to discard content.
describe("OllamaEmbeddingProvider.capMaxTokensToContext — context-aware chunk cap (#46)", () => {
    test("caps detected maxTokens to a safe fraction of the real context length", () => {
        // all-minilm: detected 512, real context 512 → must drop below context.
        expect(capMaxTokensToContext(512, 512)).toBe(
            Math.floor(512 * CONTEXT_SAFETY_FACTOR)
        );
    });

    test("keeps the detected value when it is already below the context cap", () => {
        // bge-m3: detected 2048 (payload-capped), context 8192 → cap is higher,
        // so the smaller payload-safe value wins (never inflate the chunk).
        expect(capMaxTokensToContext(2048, 8192)).toBe(2048);
    });

    test("falls back to the detected value when context length is unknown", () => {
        expect(capMaxTokensToContext(512, undefined)).toBe(512);
        expect(capMaxTokensToContext(512, 0)).toBe(512);
    });
});

// Fast-follow to #46: chunks are grouped into payload-bounded batches so a
// note's many chunks embed in a few /api/embed requests instead of one request
// per chunk, while each request stays within the transport-safe byte envelope.
describe("OllamaEmbeddingProvider.batchTextsByPayload — payload-bounded batching", () => {
    test("packs consecutive texts until the next would exceed the byte budget", () => {
        // Budget fits exactly two of these texts' request body; a third would not.
        const texts = ["aaaa", "bbbb", "cccc", "dddd", "eeee"];
        expect(batchTextsByPayload(texts, embedBody("m", ["aaaa", "bbbb"]), "m")).toEqual([
            ["aaaa", "bbbb"],
            ["cccc", "dddd"],
            ["eeee"],
        ]);
    });

    test("puts a single over-budget text in its own batch (truncate handles size server-side)", () => {
        const texts = ["aa", "this-one-is-way-too-long", "bb"];
        expect(batchTextsByPayload(texts, embedBody("m", ["aa", "bb"]), "m")).toEqual([
            ["aa"],
            ["this-one-is-way-too-long"],
            ["bb"],
        ]);
    });

    test("preserves overall order and loses no text", () => {
        const texts = Array.from({ length: 20 }, (_, i) => `t${i}`);
        const batches = batchTextsByPayload(texts, embedBody("m", ["t0", "t1"]), "m");
        expect(batches.flat()).toEqual(texts);
    });

    test("multi-byte text is measured by UTF-8 byte length", () => {
        // "안녕" = 6 bytes, "hi" = 2 bytes; a budget that fits "안녕" alone
        // leaves no room for "hi" (as 2 chars it would have fit).
        const budget = embedBody("m", ["안녕"]) + 3;
        expect(batchTextsByPayload(["안녕", "hi"], budget, "m")).toEqual([["안녕"], ["hi"]]);
        expect(batchTextsByPayload(["ab", "hi"], budget, "m")).toEqual([["ab", "hi"]]);
    });

    // The budget is the same envelope as detectMaxTokens' single-request
    // guard, which measures the JSON request body. Texts with quotes,
    // backslashes and newlines grow when JSON-escaped, so summing raw text
    // bytes let a batch's real body pass the budget.
    test("every multi-text batch's real /api/embed body stays within the default budget", () => {
        const model = "nomic-embed-text";
        const row = '| "a" | C:\\path\\to | x |\n';
        // ~1 KB chunks of table rows: escapes add well over 10% when encoded.
        const chunk = row.repeat(Math.ceil(1000 / row.length));
        const texts = Array.from({ length: 12 }, () => chunk);
        const batches = batchTextsByPayload(texts, BATCH_PAYLOAD_BUDGET_BYTES, model);
        expect(batches.flat()).toEqual(texts);
        for (const batch of batches.filter((b) => b.length > 1)) {
            const body = JSON.stringify({ model, input: batch, truncate: true });
            expect(utf8Bytes(body)).toBeLessThanOrEqual(BATCH_PAYLOAD_BUDGET_BYTES);
        }
    });

    test("counts the request body to the byte, commas included", () => {
        const texts = ["aaaa", "bbbb", "cccc"];
        const three = embedBody("m", texts);
        expect(batchTextsByPayload(texts, three, "m")).toEqual([texts]);
        expect(batchTextsByPayload(texts, three - 1, "m")).toEqual([
            ["aaaa", "bbbb"],
            ["cccc"],
        ]);
    });

    test("packs greedily: the next text would push the real body past the budget", () => {
        const model = "m";
        const texts = Array.from({ length: 30 }, (_, i) => `"q${i}"\n`.repeat(40));
        const batches = batchTextsByPayload(texts, 2048, model);
        for (let i = 0; i < batches.length - 1; i++) {
            const grown = [...batches[i], batches[i + 1][0]];
            const body = JSON.stringify({ model, input: grown, truncate: true });
            expect(utf8Bytes(body)).toBeGreaterThan(2048);
        }
    });
});

describe("OllamaEmbeddingProvider.embedTexts — request body budget", () => {
    test("includes the loaded model ID when batching actual requests", async () => {
        const model = "nomic-embed-text";
        const texts = Array.from({ length: 8 }, (_, i) => `${i}${"a".repeat(1014)}`);
        const request = vi.mocked(requestUrlWithTimeout);
        request.mockResolvedValue({
            status: 200,
            headers: {},
            arrayBuffer: new ArrayBuffer(0),
            text: "",
            json: { embeddings: [[0]], model_info: { "bert.context_length": 2048 } },
        });
        const provider = makeProvider();
        await provider.loadModel(model);
        request.mockClear();
        request.mockImplementation(async (req) => {
            const { input } = JSON.parse(req.body as string) as { input: string[] };
            return {
                status: 200,
                headers: {},
                arrayBuffer: new ArrayBuffer(0),
                text: "",
                json: { embeddings: input.map((text) => [Number(text[0])]) },
            };
        });

        // All eight texts fit only if the model ID is omitted from the estimate.
        expect(embedBody("", texts)).toBeLessThanOrEqual(8192);
        expect(embedBody(model, texts)).toBeGreaterThan(8192);
        const vectors = await provider.embedTexts(texts);
        const bodies = request.mock.calls.map(([req]) => {
            expect(req.url).toBe("http://localhost:11434/api/embed");
            expect(utf8Bytes(req.body as string)).toBeLessThanOrEqual(8192);
            return JSON.parse(req.body as string);
        });
        expect(bodies).toEqual([
            { model, input: texts.slice(0, 7), truncate: true },
            { model, input: texts.slice(7), truncate: true },
        ]);
        expect(vectors).toEqual([[0], [1], [2], [3], [4], [5], [6], [7]]);
    });
});
