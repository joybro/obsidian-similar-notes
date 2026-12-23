import { describe, expect, test, vi } from "vitest";
import type { EmptyReason } from "@/components/emptyStateText";
import { ProviderRequestTimeoutError } from "@/utils/requestWithTimeout";
import { ModelLoadGate } from "../ModelLoadGate";
import { panelEmptyReason } from "../similarNoteResults";

const answered = (status: number, body = "") =>
    new Error(`Failed to generate embeddings: ${status}. ${body}`);
const RATE = '{"error":{"code":"rate_limit_exceeded"}}';
const TYPED_URL = "http://localhost:1234/v1";

function afterLoad(error: unknown, provider: string, openaiUrl?: string) {
    let held: EmptyReason | null = null;
    const gate = new ModelLoadGate({ setWaiting: (reason) => (held = reason) });
    const retry = vi.fn(async () => {});
    gate.fail(error, provider, retry, gate.begin(), openaiUrl);
    gate.noteOpened();
    return { held, retried: retry.mock.calls.length, offers: gate.offersRetry() };
}

const afterNote = (error: unknown, provider: string, openaiUrl?: string) =>
    panelEmptyReason({
        status: "embedding-failed",
        error,
        rawCount: 0,
        threshold: 0,
        provider,
        openaiUrl,
        pendingOthers: 3,
        pendingTotal: 3,
    });

describe("a rate or usage limit (429) names whose limit it is", () => {
    test.each([
        ["openai", undefined, "OpenAI"],
        ["openai", "", "OpenAI"],
        ["openai", "https://api.openai.com/v1/", "OpenAI"],
        ["openai", TYPED_URL, null],
        ["gemini", undefined, "Gemini"],
        // The OpenAI URL is not this provider's address.
        ["gemini", TYPED_URL, "Gemini"],
        ["ollama", undefined, null],
    ])("%s at %s", (provider, url, server) => {
        for (const [error, limit] of [[answered(429), "usage"], [answered(429, RATE), "rate"]] as const) {
            // Opening a note must not spend more of the limit: Retry only.
            expect(afterLoad(error, provider, url)).toEqual({
                held: { kind: "limit-reached", limit, server, scope: "load" },
                retried: 0,
                offers: true,
            });
            expect(afterNote(error, provider, url)).toEqual({
                kind: "limit-reached", limit, server, scope: "note",
            });
        }
    });
});

describe("one note that could not be embedded", () => {
    test.each([
        ["503", answered(503), { kind: "model-server-failed", cause: "error" }],
        ["408", answered(408), { kind: "model-server-failed", cause: "timeout" }],
        ["no answer in time", new ProviderRequestTimeoutError("http://x/v1", 300_000), { kind: "model-server-failed", cause: "timeout" }],
        ["no connection", new Error("net::ERR_INTERNET_DISCONNECTED"), { kind: "model-unreachable", check: "internet" }],
        ["a refused key", answered(401), { kind: "embedding-failed" }],
        ["no such model", answered(404), { kind: "embedding-failed" }],
        ["501", answered(501), { kind: "embedding-failed" }],
        ["an unknown error", new Error("model not loaded"), { kind: "embedding-failed" }],
    ])("%s: the same line as a load that failed so", (_name, error, reason) => {
        expect(afterNote(error, "openai")).toEqual(reason);
    });

    test("Ollama not running: its own check; the built-in model has no server", () => {
        const refused = new Error("net::ERR_CONNECTION_REFUSED");
        expect(afterNote(refused, "ollama")).toEqual({ kind: "model-unreachable", check: "ollama" });
        expect(afterNote(refused, "builtin")).toEqual({ kind: "embedding-failed" });
    });
});
