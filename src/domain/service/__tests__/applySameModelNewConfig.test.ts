import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";

// Apply Changes with the same provider and model but a new server URL, API
// key or max tokens calls changeModel -> switchProvider(settings). The confirm
// text says the notes will be reindexed "with <new host>"
// (model-apply-confirmation-spec: the URL being applied wins over the saved
// one). The reindex that follows must then send its requests with the new
// configuration.

const { request } = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: request,
}));
vi.mock("obsidian");
vi.mock("../transformers.worker", () => ({ default: class {}, TransformersWorker: class {} }));

import { EmbeddingService } from "../EmbeddingService";

function openaiResponse(dim: number) {
    return {
        status: 200,
        text: "",
        json: { data: [{ embedding: new Array(dim).fill(0.1) }] },
    };
}

function ollamaResponse(dim: number) {
    return {
        status: 200,
        text: "",
        json: {
            embeddings: [new Array(dim).fill(0.1)],
            embedding: new Array(dim).fill(0.1),
            model_info: { "bert.context_length": 2048 },
        },
    };
}

beforeEach(() => {
    request.mockReset();
});

const lastUrl = () =>
    (request.mock.calls.at(-1)?.[0] as { url: string }).url;
const lastAuth = () =>
    (request.mock.calls.at(-1)?.[0] as { headers?: Record<string, string> })
        .headers?.Authorization;

describe("Apply with the same provider and model but a new connection", () => {
    test("OpenAI-compatible: a new server URL and API key are used by the reindex", async () => {
        request.mockResolvedValue(openaiResponse(3));
        const service = new EmbeddingService();
        const base = {
            modelProvider: "openai",
            openaiModel: "text-embedding-3-small",
            openaiMaxTokens: 8191,
        } as SimilarNotesSettings;

        await service.switchProvider({
            ...base,
            openaiUrl: "http://server-a:1234/v1",
            openaiApiKey: "old-key",
        });
        // The user applies a new server and key for the same model.
        await service.switchProvider({
            ...base,
            openaiUrl: "http://server-b:5678/v1",
            openaiApiKey: "new-key",
        });

        await service.embedTexts(["a note"]);
        expect(lastUrl()).toBe("http://server-b:5678/v1/embeddings");
        expect(lastAuth()).toBe("Bearer new-key");
    });

    test("OpenAI-compatible: a new max tokens value changes the chunk ceiling", async () => {
        request.mockResolvedValue(openaiResponse(3));
        const service = new EmbeddingService();
        const base = {
            modelProvider: "openai",
            openaiModel: "text-embedding-3-small",
            openaiUrl: "http://server-a:1234/v1",
            openaiApiKey: "k",
        } as SimilarNotesSettings;

        await service.switchProvider({ ...base, openaiMaxTokens: 8191 });
        await service.switchProvider({ ...base, openaiMaxTokens: 256 });

        expect(service.getMaxTokens()).toBe(256);
    });

    test("Ollama: a new server URL is used by the reindex", async () => {
        request.mockResolvedValue(ollamaResponse(3));
        const service = new EmbeddingService();
        const base = {
            modelProvider: "ollama",
            ollamaModel: "nomic-embed-text",
        } as SimilarNotesSettings;

        await service.switchProvider({ ...base, ollamaUrl: "http://old-host:11434" });
        await service.switchProvider({ ...base, ollamaUrl: "http://new-host:11434" });

        await service.embedTexts(["a note"]);
        expect(lastUrl()).toMatch(/^http:\/\/new-host:11434\//);
    });
});
