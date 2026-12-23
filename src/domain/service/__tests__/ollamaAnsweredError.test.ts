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
        [500, "down", "HTTP 500. Check the model in Settings."],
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
