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

    test("OpenAI 호환 모델의 사용자 지정 한도를 적용하고 기본값으로 돌아간다", async () => {
        request.mockResolvedValue(openaiResponse(3));
        const service = new EmbeddingService();
        const base = {
            modelProvider: "openai",
            openaiModel: "local-embedding-model",
            openaiUrl: "http://server-a:1234/v1",
            openaiApiKey: "k",
        } as SimilarNotesSettings;

        await service.switchProvider({ ...base, openaiMaxTokens: 256 });
        expect(service.getMaxTokens()).toBe(256);

        await service.switchProvider(base);
        expect(service.getMaxTokens()).toBe(8191);
    });

    test.each([
        ["https://api.openai.com/v1", "text-embedding-3-small"],
        ["http://server-a:1234/v1", "text-embedding-3-large"],
        ["http://server-a:1234/v1", undefined],
    ])("ignores the custom token limit at %s with the listed model %s", async (openaiUrl, openaiModel) => {
        request.mockResolvedValue(openaiResponse(3));
        const service = new EmbeddingService();
        const settings = {
            modelProvider: "openai",
            openaiModel: "local-embedding-model",
            openaiUrl,
            openaiApiKey: "k",
            openaiMaxTokens: 256,
        } as SimilarNotesSettings;

        await service.switchProvider(settings);
        expect(service.getMaxTokens()).toBe(256);

        await service.switchProvider({ ...settings, openaiModel });
        expect(service.getMaxTokens()).toBe(8191);

        await service.switchProvider(settings);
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
