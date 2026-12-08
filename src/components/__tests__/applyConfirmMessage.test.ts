import { describe, expect, it, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import {
    applyConfirmMessage,
    BUILTIN_DOWNLOAD_MESSAGE,
    MODEL_CHANGE_MESSAGE,
} from "../applyConfirmMessage";
import { applyModelChanges } from "../modelChangesApplier";

const opened: string[] = [];
vi.mock("obsidian");
vi.mock("../LoadModelModal", () => ({
    LoadModelModal: class {
        constructor(_app: unknown, message: string) {
            opened.push(message);
        }
        open() {}
    },
}));

const saved = {
    modelProvider: "openai",
    modelId: "sentence-transformers/all-MiniLM-L6-v2",
    openaiUrl: "https://api.openai.com/v1",
    openaiApiKey: "",
    openaiModel: "text-embedding-3-small",
    geminiApiKey: "",
    geminiModel: "gemini-embedding-001",
    ollamaModel: "nomic-embed-text",
} as unknown as SimilarNotesSettings;

describe("applyConfirmMessage", () => {
    it.each([
        ["", "OpenAI"],
        ["https://api.openai.com/v1/", "OpenAI"],
        ["http://localhost:3917/v1", "localhost:3917"],
        ["https://openrouter.ai/api/v1", "openrouter.ai"],
        ["not-a-url?secret=private", "configured server"],
        ["https://user:secret@example.com:3917/v1?key=private", "example.com:3917"],
    ])("names the server for %s without exposing other URL parts", (openaiUrl, label) => {
        expect(applyConfirmMessage({
            provider: "openai", modelId: "text-embedding-3-small", settings: saved,
            indexedNoteCount: 0, openaiUrl,
        })).toBe(`Similar Notes will index your notes with ${label}. Do you want to continue?`);
        expect(applyConfirmMessage({
            provider: "openai", modelId: "text-embedding-3-small", settings: saved,
            indexedNoteCount: 12, openaiUrl,
        })).toBe(`Similar Notes will reindex all your notes with ${label}. Do you want to continue?`);
    });

    it("says it will index with the provider when the index is empty", () => {
        expect(
            applyConfirmMessage({ provider: "openai", modelId: "text-embedding-3-small", settings: saved, indexedNoteCount: 0 })
        ).toBe("Similar Notes will index your notes with OpenAI. Do you want to continue?");
        // Switching provider on an empty index: still nothing to reindex.
        expect(
            applyConfirmMessage({ provider: "gemini", modelId: "gemini-embedding-001", settings: saved, indexedNoteCount: 0 })
        ).toBe("Similar Notes will index your notes with Gemini. Do you want to continue?");
    });

    it("says reindex, not model change, when only the key or URL changes", () => {
        expect(
            applyConfirmMessage({ provider: "openai", modelId: "text-embedding-3-small", settings: saved, indexedNoteCount: 12 })
        ).toBe("Similar Notes will reindex all your notes with OpenAI. Do you want to continue?");
    });

    it("keeps the model-change text when the provider or model really changes", () => {
        expect(
            applyConfirmMessage({ provider: "gemini", modelId: "gemini-embedding-001", settings: saved, indexedNoteCount: 12 })
        ).toBe(MODEL_CHANGE_MESSAGE);
        expect(
            applyConfirmMessage({ provider: "openai", modelId: "text-embedding-3-large", settings: saved, indexedNoteCount: 12 })
        ).toBe(MODEL_CHANGE_MESSAGE);
    });

    it("keeps the model-change text when the index size is unknown", () => {
        expect(
            applyConfirmMessage({ provider: "openai", modelId: "text-embedding-3-small", settings: saved })
        ).toBe(MODEL_CHANGE_MESSAGE);
    });

    it("keeps the built-in download text", () => {
        expect(
            applyConfirmMessage({ provider: "builtin", modelId: "x", settings: saved, indexedNoteCount: 0 })
        ).toBe(BUILTIN_DOWNLOAD_MESSAGE);
    });
});

describe("applyModelChanges confirm dialog", () => {
    it("uses the pending URL instead of the saved URL", async () => {
        opened.length = 0;
        await applyModelChanges({
            plugin: {} as never,
            settingsService: {} as never,
            app: {} as never,
            settings: saved,
            tempModelProvider: "openai",
            tempOpenaiUrl: "http://localhost:3917/v1",
            tempOpenaiModel: "text-embedding-3-small",
            indexedNoteCount: 0,
            onComplete: () => {},
        });
        expect(opened).toEqual(["Similar Notes will index your notes with localhost:3917. Do you want to continue?"]);
    });

    it("first key on an empty index: the dialog says index with OpenAI", async () => {
        opened.length = 0;
        await applyModelChanges({
            plugin: {} as never,
            settingsService: {} as never,
            app: {} as never,
            settings: saved,
            tempModelProvider: "openai",
            tempOpenaiApiKey: "sk-test",
            tempOpenaiModel: "text-embedding-3-small",
            indexedNoteCount: 0,
            onComplete: () => {},
        });
        expect(opened).toEqual(["Similar Notes will index your notes with OpenAI. Do you want to continue?"]);
    });
});
