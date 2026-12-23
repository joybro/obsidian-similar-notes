import { beforeEach, describe, expect, test, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: request,
}));

import { describeIndexFailure, searchFailureNoticeText } from "@/utils/errorHandling";
import { OllamaEmbeddingProvider } from "../OllamaEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";

const NO_CONNECTION_ERRORS = [
    "net::ERR_CONNECTION_REFUSED",
    "net::ERR_NAME_NOT_RESOLVED",
    "net::ERR_ADDRESS_UNREACHABLE",
    "net::ERR_CONNECTION_TIMED_OUT",
    "net::ERR_INTERNET_DISCONNECTED",
    "net::ERR_NETWORK_CHANGED",
];

const OLLAMA_HINT =
    "couldn't reach the model server. If you use Ollama, check that it's running.";

beforeEach(() => {
    request.mockReset();
});

// A provider whose model loaded while the server was up; every request after
// that reaches no server.
async function loadedOllama(netError: string): Promise<OllamaEmbeddingProvider> {
    request.mockResolvedValue({
        status: 200,
        text: "",
        json: { models: [], embeddings: [[0.1, 0.2]] },
    });
    const provider = new OllamaEmbeddingProvider({ url: "http://192.168.0.9:11434", model: "m" });
    await provider.loadModel("m");
    request.mockRejectedValue(new Error(netError));
    return provider;
}

// An Ollama server usually runs on the user's own machine or network: the
// internet connection is not what to check, whichever way it was not reached.
describe("an Ollama server that stops being reachable after the load", () => {
    test.each(NO_CONNECTION_ERRORS)("a search (%s) names Ollama", async (netError) => {
        const provider = await loadedOllama(netError);
        const error = await provider.embedText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            `Similar Notes: search failed: ${OLLAMA_HINT}`
        );
    });

    test.each(NO_CONNECTION_ERRORS)("indexing a note (%s) names Ollama", async (netError) => {
        const provider = await loadedOllama(netError);
        const error = await provider.embedTexts(["one", "two"]).catch((e: unknown) => e);
        expect(describeIndexFailure(error)).toBe(OLLAMA_HINT);
    });
});

describe("an OpenAI-compatible server at a typed address keeps its own sentence", () => {
    test.each(NO_CONNECTION_ERRORS)("search and indexing (%s) name the address", async (netError) => {
        request.mockResolvedValue({
            status: 200,
            text: "",
            json: { data: [{ index: 0, embedding: [0.1, 0.2] }] },
        });
        const url = "http://192.168.0.9:1234/v1";
        const provider = new OpenAIEmbeddingProvider({ url, apiKey: "", model: "m" });
        await provider.loadModel("m");
        const sentence = `couldn't reach the server at ${url}. Check the server URL and that the server is running.`;

        request.mockRejectedValue(new Error(netError));
        const searchError = await provider.embedText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(searchError)).toBe(`Similar Notes: search failed: ${sentence}`);

        request.mockRejectedValue(new Error(netError));
        const indexError = await provider.embedTexts(["one", "two"]).catch((e: unknown) => e);
        expect(describeIndexFailure(indexError)).toBe(sentence);
    });
});
