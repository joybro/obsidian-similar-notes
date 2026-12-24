import { beforeEach, describe, expect, test, vi } from "vitest";

const { request, notices } = vi.hoisted(() => ({
    request: vi.fn(),
    notices: [] as string[],
}));

vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: request,
}));

vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    Notice: class {
        constructor(message: string) {
            notices.push(message);
        }
    },
}));

import { ModelLoadGate } from "@/application/ModelLoadGate";
import type { EmptyReason } from "@/components/emptyStateText";
import { loadFailureNotices } from "@/utils/errorHandling";
import type { EmbeddingProvider } from "../EmbeddingProvider";
import { OllamaEmbeddingProvider } from "../OllamaEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";

beforeEach(() => {
    request.mockReset();
    notices.length = 0;
    loadFailureNotices.reset();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// The plugin's load, as main.ts runs it: begin, load, fail with a retry.
function plugin(name: "ollama" | "openai") {
    const panel: { held: EmptyReason | null } = { held: null };
    const gate = new ModelLoadGate({ setWaiting: (reason) => (panel.held = reason) });
    const provider: EmbeddingProvider =
        name === "ollama"
            ? new OllamaEmbeddingProvider({ url: "http://localhost:11434/v1", model: "m" })
            : new OpenAIEmbeddingProvider({ url: "http://localhost:1234/v1", apiKey: "", model: "m" });
    const load = async (): Promise<void> => {
        const id = gate.begin();
        try {
            await provider.loadModel("m");
            gate.finish(id);
        } catch (error) {
            gate.fail(error, name, load, id);
        }
    };
    return { gate, load, panel };
}

describe("an Ollama server that answers the load with an HTTP error", () => {
    test.each([
        [404, "404 page not found", "the model or API address wasn't found. Check the model name and server URL in settings."],
        [403, "", "the provider refused access. Check your account's access settings with the provider."],
        [501, "no embeddings", "HTTP 501. Check the model in Settings."],
    ])("%i: a failed load, not an unreachable server", async (status, text, sentence) => {
        request.mockResolvedValue({ status, text, json: {} });

        // The reference: an OpenAI-compatible server with the same answer.
        await plugin("openai").load();
        expect(notices).toEqual([`Similar Notes: Failed to load OpenAI model: ${sentence}`]);
        notices.length = 0;
        request.mockClear();

        const { gate, load, panel } = plugin("ollama");
        await load();
        expect(notices).toEqual([`Similar Notes: Failed to load Ollama model: ${sentence}`]);
        expect(panel.held).toEqual({ kind: "model-load-failed" });
        expect(gate.canRetry()).toBe(false);

        for (let i = 0; i < 3; i++) {
            gate.noteOpened();
            await settle();
        }
        expect(request).toHaveBeenCalledTimes(1);
    });
});

describe("an Ollama server that gives no answer to the load", () => {
    test.each([
        "net::ERR_CONNECTION_REFUSED",
        "net::ERR_NAME_NOT_RESOLVED",
        "Request timed out",
    ])("%s: unreachable, loaded again on note open", async (message) => {
        request.mockRejectedValue(new Error(message));
        const { gate, load, panel } = plugin("ollama");
        await load();
        expect(notices).toEqual([
            "Similar Notes: Failed to load Ollama model: Cannot connect to Ollama server - check if Ollama is running",
        ]);
        expect(panel.held).toEqual({ kind: "model-unreachable", check: "ollama" });
        expect(gate.canRetry()).toBe(true);

        gate.noteOpened();
        await settle();
        expect(request).toHaveBeenCalledTimes(2);
    });
});

// /api/tags answers and the load's first embedding fails (docs/panel-empty-states-spec.md).
describe("an Ollama server that lists its models but fails the embedding", () => {
    const TAGS = { status: 200, text: "", json: { models: [] } };
    const answer = (embed: () => Promise<unknown>) =>
        request.mockImplementation(async ({ url }: { url: string }) =>
            url.endsWith("/api/tags") ? TAGS : embed()
        );
    const timeout = () =>
        Object.assign(new Error("Request timed out after 300s"), { name: "ProviderRequestTimeoutError" });
    const NOT_FOUND = 'model "m" not found, try pulling it first';

    test.each([
        ["503", async () => ({ status: 503, text: "busy", json: {} }), "the model server had an error (503). Wait a moment and try again.", { kind: "model-server-failed", cause: "error" }, true],
        ["500 whose body talks about a network fetch", async () => ({ status: 500, text: "network fetch", json: {} }), "the model server had an error (500). Wait a moment and try again.", { kind: "model-server-failed", cause: "error" }, true],
        ["no answer in time", async () => { throw timeout(); }, "the model server didn't answer in time. Wait a moment and try again.", { kind: "model-server-failed", cause: "timeout" }, true],
        ["refused", async () => { throw new Error("net::ERR_CONNECTION_REFUSED"); }, "couldn't reach the model server. If you use Ollama, check that it's running.", { kind: "model-unreachable", check: "ollama" }, true],
        ["model not installed", async () => ({ status: 404, text: JSON.stringify({ error: NOT_FOUND }), json: {} }), "Model not found - check if model is installed in Ollama", { kind: "model-load-failed" }, false],
        ["404 from a web page", async () => ({ status: 404, text: '<img fetchPriority="high"> network webgpu NOT_FOUND', json: {} }), "the model or API address wasn't found. Check the model name and server URL in settings.", { kind: "model-load-failed" }, false],
        ["404 from something else", async () => ({ status: 404, text: "404 page not found", json: {} }), "the model or API address wasn't found. Check the model name and server URL in settings.", { kind: "model-load-failed" }, false],
    ] as const)("%s: the cause, not a missing model", async (_name, embed, sentence, held, reloads) => {
        answer(embed);
        const { gate, load, panel } = plugin("ollama");
        await load();
        expect(notices).toEqual([`Similar Notes: Failed to load Ollama model: ${sentence}`]);
        expect(panel.held).toEqual(held);
        expect(gate.canRetry()).toBe(reloads);
        expect(gate.offersRetry()).toBe(true);
    });
});

describe("a server that failed by itself is loaded again on note open", () => {
    test.each(["ollama", "openai"] as const)("%s: one Notice while it keeps failing, results' load once it works", async (name) => {
        request.mockResolvedValue({ status: 503, text: "", json: {} });
        const { gate, load, panel } = plugin(name);
        await load();
        for (let i = 0; i < 3; i++) {
            gate.noteOpened();
            await settle();
        }
        expect(request).toHaveBeenCalledTimes(4);
        expect(notices).toHaveLength(1);
        expect(panel.held).toEqual({ kind: "model-server-failed", cause: "error" });

        request.mockResolvedValue({
            status: 200,
            text: "",
            json: { models: [], embeddings: [[1, 0]], data: [{ index: 0, embedding: [1, 0] }] },
        });
        gate.noteOpened();
        await settle();
        await settle();
        expect(panel.held).toBeNull();
        expect(gate.offersRetry()).toBe(false);
    });
});

// The load asks /api/show for the model's context length, which bounds the
// chunk size (docs/ollama-embedding-sizing-spec.md, "Context ceiling").
describe("an Ollama server that embeds but does not tell the context length", () => {
    const SHOW = {
        status: 200,
        text: "",
        json: { model_info: { "general.architecture": "bert", "bert.context_length": 512 } },
    };
    const answer = (show: () => Promise<unknown>) =>
        request.mockImplementation(async ({ url }: { url: string }) =>
            url.endsWith("/api/show")
                ? show()
                : { status: 200, text: "", json: { models: [], embeddings: [[1, 0]] } }
        );
    const load = async (show: () => Promise<unknown>) => {
        answer(show);
        const provider = new OllamaEmbeddingProvider({ url: "http://localhost:11434", model: "m" });
        return provider.loadModel("m");
    };

    test("control: the context length bounds the input size", async () => {
        expect((await load(async () => SHOW)).maxTokens).toBe(256);
    });

    test.each([
        ["503", async () => ({ status: 503, text: "busy", json: {} }), "the model server had an error (503). Wait a moment and try again.", { kind: "model-server-failed", cause: "error" }, true],
        ["429", async () => ({ status: 429, text: "", json: {} }), "the provider's usage limit was reached. Check your plan and usage limits with the provider.", { kind: "limit-reached", limit: "usage", server: null, scope: "load" }, false],
        ["no answer in time", async () => { throw Object.assign(new Error("Request timed out after 300s"), { name: "ProviderRequestTimeoutError" }); }, "the model server didn't answer in time. Wait a moment and try again.", { kind: "model-server-failed", cause: "timeout" }, true],
        ["refused", async () => { throw new Error("net::ERR_CONNECTION_REFUSED"); }, "couldn't reach the model server. If you use Ollama, check that it's running.", { kind: "model-unreachable", check: "ollama" }, true],
        ["host name not resolved", async () => { throw new Error("net::ERR_NAME_NOT_RESOLVED"); }, "couldn't reach the model server. If you use Ollama, check that it's running.", { kind: "model-unreachable", check: "ollama" }, true],
    ] as const)("%s: the load fails with that cause instead of dropping the bound", async (_name, show, sentence, held, reloads) => {
        answer(show);
        const run = plugin("ollama");
        await run.load();
        expect(notices).toEqual([`Similar Notes: Failed to load Ollama model: ${sentence}`]);
        expect(run.panel.held).toEqual(held);
        expect(run.gate.canRetry()).toBe(reloads);
        expect(run.gate.offersRetry()).toBe(true);
    });

    test.each([
        ["404 (a server without /api/show)", async () => ({ status: 404, text: "404 page not found", json: {} })],
        ["501", async () => ({ status: 501, text: "", json: {} })],
        ["an answer without the length", async () => ({ status: 200, text: "", json: {} })],
        ["an answer that is not JSON", async () => ({ status: 200, text: "x", get json(): unknown { throw new SyntaxError("Unexpected token"); } })],
    ])("%s: loads with the detected size", async (_name, show) => {
        expect((await load(show)).maxTokens).toBe(2048);
    });
});
