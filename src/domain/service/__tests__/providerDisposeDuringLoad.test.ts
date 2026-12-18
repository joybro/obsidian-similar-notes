import { beforeEach, describe, expect, test, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";

// A provider replaced while its load still waits on the server must not speak
// for the newer one: its late failure shows no Notice and emits no error.
const notices = vi.hoisted(() => [] as string[]);
const pending = vi.hoisted(() => [] as { resolve: (v: unknown) => void; reject: (e: unknown) => void }[]);

vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    Notice: class {
        constructor(message: string) {
            notices.push(message);
        }
        setMessage() {
            return this;
        }
    },
}));

function deferred(): Promise<never> {
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
}

vi.mock("@/adapter/openai", () => ({
    OpenAIClient: class {
        embedText() {
            return deferred();
        }
        embedTexts() {
            return deferred();
        }
        setBaseUrl() {}
        setApiKey() {}
    },
    UsageTracker: class {},
}));

vi.mock("@/adapter/gemini", () => ({
    GeminiClient: class {
        embedText() {
            return deferred();
        }
        async countTokens() {
            return 3;
        }
        setApiKey() {}
    },
}));

vi.mock("@/adapter/ollama", () => ({
    OllamaClient: class {
        testConnection() {
            return deferred();
        }
        setBaseUrl() {}
    },
}));

vi.mock("../transformers.worker", () => ({
    default: class {},
    TransformersWorker: class {},
}));

import { ResourceReleasedError } from "@/infrastructure/IdleResource";
import { EmbeddingService } from "../EmbeddingService";
import { TextSearchService } from "../TextSearchService";
import { GeminiEmbeddingProvider } from "../GeminiEmbeddingProvider";
import { OllamaEmbeddingProvider } from "../OllamaEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";

beforeEach(() => {
    notices.length = 0;
    pending.length = 0;
});

const flush = () => new Promise((r) => setTimeout(r, 0));

const providers = {
    openai: () =>
        new OpenAIEmbeddingProvider({ url: "https://api.openai.com/v1", apiKey: "k", model: "m" }),
    gemini: () => new GeminiEmbeddingProvider({ apiKey: "k", model: "m" }),
    ollama: () => new OllamaEmbeddingProvider({ url: "http://localhost:11434", model: "m" }),
};

describe("provider disposed while its load is in flight", () => {
    for (const [name, make] of Object.entries(providers)) {
        test(`${name}: a late load failure shows no Notice and emits no error`, async () => {
            const provider = make();
            const errors: (string | null)[] = [];
            provider.getModelError$().subscribe((e) => errors.push(e));
            const load = provider.loadModel("m");
            await flush();
            provider.dispose();
            errors.length = 0;
            pending[0].reject(new Error("Failed to generate embeddings: 401."));
            await expect(load).rejects.toThrow();
            expect(notices).toEqual([]);
            expect(errors).toEqual([]);
        });
    }
});

describe("EmbeddingService overlapping switches", () => {
    test("a replaced switch that finishes late does not overwrite the provider type", async () => {
        const service = new EmbeddingService();
        const first = service.switchProvider({
            modelProvider: "openai",
            openaiUrl: "https://api.openai.com/v1",
            openaiApiKey: "k",
            openaiModel: "m",
        } as SimilarNotesSettings);
        await flush();
        const second = service.switchProvider({
            modelProvider: "gemini",
            geminiApiKey: "k",
            geminiModel: "g",
        } as SimilarNotesSettings);
        await flush();
        // The newer (gemini) load finishes first, the replaced one after it.
        pending[1].resolve({ embedding: [0, 0, 0] });
        await second;
        pending[0].resolve({ embedding: [0, 0] });
        await first;
        expect(service.getCurrentModelId()).toBe("g");
        expect(service.getCurrentProviderType()).toBe("gemini");
    });
});

describe("EmbeddingService embed request outliving its provider", () => {
    test("vectors from a replaced provider are not returned as the new model's", async () => {
        const service = new EmbeddingService();
        const first = service.switchProvider({
            modelProvider: "openai",
            openaiUrl: "https://api.openai.com/v1",
            openaiApiKey: "k",
            openaiModel: "m",
        } as SimilarNotesSettings);
        await flush();
        pending[0].resolve({ embedding: [0, 0] });
        await first;
        // A note's embedding is in flight when the model is changed.
        const embed = service.embedTexts(["note"]);
        await flush();
        const second = service.switchProvider({
            modelProvider: "gemini",
            geminiApiKey: "k",
            geminiModel: "g",
        } as SimilarNotesSettings);
        await flush();
        pending[2].resolve({ embedding: [0, 0, 0] });
        await second;
        // The old model answers late, with its own vector size.
        pending[1].resolve({ embeddings: [[1, 1]] });
        await expect(embed).rejects.toBeInstanceOf(ResourceReleasedError);
    });

    test.each(["batch", "single"] as const)("a late %s failure from a replaced provider is reported as released", async (kind) => {
        const service = new EmbeddingService();
        const first = service.switchProvider({
            modelProvider: "openai",
            openaiUrl: "https://api.openai.com/v1",
            openaiApiKey: "k",
            openaiModel: "m",
        } as SimilarNotesSettings);
        await flush();
        pending[0].resolve({ embedding: [0, 0] });
        await first;
        const embed = kind === "batch" ? service.embedTexts(["note"]) : service.embedText("query");
        await flush();
        const second = service.switchProvider({
            modelProvider: "gemini",
            geminiApiKey: "k",
            geminiModel: "g",
        } as SimilarNotesSettings);
        await flush();
        pending[2].resolve({ embedding: [0, 0, 0] });
        await second;
        // The old model's request fails after the switch completed.
        pending[1].reject(new Error("Failed to generate embeddings: 401."));
        await expect(embed).rejects.toBeInstanceOf(ResourceReleasedError);
    });
});

describe("semantic search during a provider switch", () => {
    test("a late query embedding never reaches the new vector store", async () => {
        const service = new EmbeddingService();
        const first = service.switchProvider({
            modelProvider: "openai",
            openaiUrl: "https://api.openai.com/v1",
            openaiApiKey: "k",
            openaiModel: "m",
        } as SimilarNotesSettings);
        await flush();
        pending[0].resolve({ embedding: [0, 0] });
        await first;
        const findSimilarChunks = vi.fn().mockResolvedValue([]);
        const search = new TextSearchService({ findSimilarChunks } as never, service);
        const oldQuery = search.findSimilarNotesFromText("old query");
        await flush();
        const second = service.switchProvider({
            modelProvider: "gemini",
            geminiApiKey: "k",
            geminiModel: "g",
        } as SimilarNotesSettings);
        await flush();
        pending[2].resolve({ embedding: [0, 0, 0] });
        await second;
        pending[1].resolve({ embedding: [1, 1] });
        await expect(oldQuery).rejects.toBeInstanceOf(ResourceReleasedError);
        expect(findSimilarChunks).not.toHaveBeenCalled();

        const newQuery = search.findSimilarNotesFromText("new query");
        await flush();
        pending[3].resolve({ embedding: [2, 2, 2] });
        await newQuery;
        expect(findSimilarChunks).toHaveBeenCalledWith([2, 2, 2], 30, 0, []);
    });
});
