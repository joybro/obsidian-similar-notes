import { describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "@/adapter/openai";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { getOpenAISettingBuilders } from "../OpenAISettingsSection";

vi.mock("obsidian");

describe("OpenAI Test connection with the server URL cleared", () => {
    it("tests the default URL, the one Apply will use", async () => {
        const urls: string[] = [];
        const testConnection = vi
            .spyOn(OpenAIClient.prototype, "embedText")
            .mockImplementation(async function (this: OpenAIClient) {
                urls.push(this.getBaseUrl());
                return {} as never;
            });
        const rows = getOpenAISettingBuilders({
            settings: { openaiUrl: "http://localhost:1234/v1" } as SimilarNotesSettings,
            tempOpenaiUrl: "",
            tempOpenaiApiKey: "sk-test",
            tempOpenaiModel: "text-embedding-3-small",
            tempOpenaiMaxTokens: undefined,
            onOpenaiUrlChange: vi.fn(),
            onOpenaiApiKeyChange: vi.fn(),
            onOpenaiModelChange: vi.fn(),
            onOpenaiMaxTokensChange: vi.fn(),
            onRender: vi.fn(),
            getTempValues: () => ({ url: "", apiKey: "sk-test", model: "text-embedding-3-small" }),
        });
        let click: (() => Promise<void>) | undefined;
        const button = {
            setButtonText: () => button,
            onClick: (fn: () => Promise<void>) => {
                click = fn;
                return button;
            },
        };
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addButton: (cb: (b: typeof button) => void) => {
                cb(button);
                return setting;
            },
        };
        rows.find((row) => row.name === "Test connection")?.render(setting as never, undefined as never);
        await click?.();

        expect(urls).toEqual(["https://api.openai.com/v1"]);
        testConnection.mockRestore();
    });
});
