import { describe, expect, it, vi } from "vitest";
import { GeminiClient } from "@/adapter/gemini";
import { OpenAIClient } from "@/adapter/openai";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { getGeminiSettingBuilders } from "../GeminiSettingsSection";
import { getOpenAISettingBuilders } from "../OpenAISettingsSection";
import type { SettingRow } from "../settingDefinitions";
import { testFailureNoticeText } from "../testFailureNotice";

const notices = vi.hoisted(() => [] as string[]);
const hidden = vi.hoisted(() => [] as string[]);
// The duration each notice was given, in step with `notices` (undefined: the
// default, which takes the notice down after a few seconds).
const durations = vi.hoisted(() => [] as Array<number | undefined>);
vi.mock("obsidian", async (importOriginal) => {
    const actual = await importOriginal<typeof import("obsidian")>();
    class Notice {
        constructor(private message: string, duration?: number) {
            notices.push(message);
            durations.push(duration);
        }
        hide() {
            hidden.push(this.message);
        }
    }
    return { ...actual, Notice };
});

describe("testFailureNoticeText", () => {
    it("names a rejected key", () => {
        // The body OpenAI sends for a wrong key.
        const error = new Error(
            `Failed to generate embedding: 401. {"error":{"message":"Incorrect API key provided: sk-x.","code":"invalid_api_key"}}`
        );
        expect(testFailureNoticeText(error)).toBe(
            "Test failed: the API key was rejected. Check it in settings."
        );
    });

    it("names a missing model", () => {
        const error = new Error(
            `Failed to generate embedding: 404. {"error":{"message":"The model \`x\` does not exist","code":"model_not_found"}}`
        );
        expect(testFailureNoticeText(error)).toBe(
            "Test failed: the model wasn't found. Check the model name in settings."
        );
    });

    it("names a server that is not listening", () => {
        expect(testFailureNoticeText(new Error("net::ERR_CONNECTION_REFUSED"))).toBe(
            "Test failed: couldn't reach the model server. If you use Ollama, check that it's running."
        );
    });

    it("names the server the Test button tried, not Ollama, when the caller gives one", () => {
        expect(
            testFailureNoticeText(
                new Error("net::ERR_CONNECTION_REFUSED"),
                "couldn't reach the server at http://localhost:1234/v1."
            )
        ).toBe("Test failed: couldn't reach the server at http://localhost:1234/v1.");
    });

    // The names Chromium gives when no connection could be made. With the
    // internet down the error is one of these, not a refusal.
    it.each([
        "net::ERR_NAME_NOT_RESOLVED",
        "net::ERR_INTERNET_DISCONNECTED",
        "net::ERR_ADDRESS_UNREACHABLE",
        "net::ERR_NETWORK_CHANGED",
        "net::ERR_CONNECTION_TIMED_OUT",
    ])("uses the caller's sentence when no connection could be made (%s)", (message) => {
        expect(
            testFailureNoticeText(new Error(message), "couldn't reach the Gemini server.")
        ).toBe("Test failed: couldn't reach the Gemini server.");
    });

    it("does not call a certificate error an unreachable server", () => {
        expect(
            testFailureNoticeText(
                new Error("net::ERR_CERT_AUTHORITY_INVALID"),
                "couldn't reach the Gemini server."
            )
        ).toBe("Test failed. net::ERR_CERT_AUTHORITY_INVALID");
    });

    it("keeps a known cause when the server did answer", () => {
        const error = new Error(
            `Failed to generate embedding: 401. {"error":{"code":"invalid_api_key"}}`
        );
        expect(testFailureNoticeText(error, "couldn't reach the server.")).toBe(
            "Test failed: the API key was rejected. Check it in settings."
        );
    });

    it("shows any other error as it came", () => {
        expect(
            testFailureNoticeText(new Error("Failed to generate embedding: 500. upstream down"))
        ).toBe("Test failed. Failed to generate embedding: 500. upstream down");
    });
});

// Renders the "Test connection" row and returns its click handler.
function testClick(rows: SettingRow[]): () => Promise<void> {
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
    if (!click) throw new Error("no Test button");
    return click;
}

const WRONG_KEY = new Error(
    `Failed to generate embedding: 401. {"error":{"message":"Incorrect API key provided: sk-x.","code":"invalid_api_key"}}`
);

describe("Test connection says what failed", () => {
    it("OpenAI: a rejected key is not reported as a failed connection", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi.spyOn(OpenAIClient.prototype, "embedText").mockRejectedValue(WRONG_KEY);
        const values = { url: "http://localhost:1234/v1", apiKey: "sk-x", model: "m" };
        const click = testClick(
            getOpenAISettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempOpenaiUrl: values.url,
                tempOpenaiApiKey: values.apiKey,
                tempOpenaiModel: values.model,
                tempOpenaiMaxTokens: undefined,
                onOpenaiUrlChange: vi.fn(),
                onOpenaiApiKeyChange: vi.fn(),
                onOpenaiModelChange: vi.fn(),
                onOpenaiMaxTokensChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        hidden.length = 0;
        await click();

        expect(notices.at(-1)).toBe("Test failed: the API key was rejected. Check it in settings.");
        expect(hidden).toEqual([notices[0]]);
        // The progress notice waits for the answer, however slow the server is.
        expect(durations[0]).toBe(0);
        spy.mockRestore();
    });

    it("Gemini: a rejected key is not reported as a failed connection", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi.spyOn(GeminiClient.prototype, "embedText").mockRejectedValue(
            new Error(
                `Failed to generate embedding: 400. {"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}`
            )
        );
        const values = { apiKey: "bad", model: "gemini-embedding-001" };
        const click = testClick(
            getGeminiSettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempGeminiApiKey: values.apiKey,
                tempGeminiModel: values.model,
                onGeminiApiKeyChange: vi.fn(),
                onGeminiModelChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        hidden.length = 0;
        await click();

        expect(notices.at(-1)).toBe("Test failed: the API key was rejected. Check it in settings.");
        expect(hidden).toEqual([notices[0]]);
        // The progress notice waits for the answer, however slow the server is.
        expect(durations[0]).toBe(0);
        spy.mockRestore();
    });

    it("OpenAI: success still says so", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi.spyOn(OpenAIClient.prototype, "embedText").mockResolvedValue({} as never);
        const values = { url: "http://localhost:1234/v1", apiKey: "sk-x", model: "m" };
        const click = testClick(
            getOpenAISettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempOpenaiUrl: values.url,
                tempOpenaiApiKey: values.apiKey,
                tempOpenaiModel: values.model,
                tempOpenaiMaxTokens: undefined,
                onOpenaiUrlChange: vi.fn(),
                onOpenaiApiKeyChange: vi.fn(),
                onOpenaiModelChange: vi.fn(),
                onOpenaiMaxTokensChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        hidden.length = 0;
        await click();

        expect(notices.at(-1)).toBe("Connection successful! Model is ready for embeddings.");
        expect(hidden).toEqual([notices[0]]);
        // The progress notice waits for the answer, however slow the server is.
        expect(durations[0]).toBe(0);
        spy.mockRestore();
    });

    it("Gemini: success takes the progress notice down", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi.spyOn(GeminiClient.prototype, "embedText").mockResolvedValue({} as never);
        const values = { apiKey: "key", model: "gemini-embedding-001" };
        const click = testClick(
            getGeminiSettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempGeminiApiKey: values.apiKey,
                tempGeminiModel: values.model,
                onGeminiApiKeyChange: vi.fn(),
                onGeminiModelChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        hidden.length = 0;
        await click();

        expect(notices.at(-1)).toBe("Connection successful! Model is ready for embeddings.");
        expect(hidden).toEqual([notices[0]]);
        expect(durations[0]).toBe(0);
        spy.mockRestore();
    });

    it("OpenAI: a server that refuses the connection is named by its URL", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi
            .spyOn(OpenAIClient.prototype, "embedText")
            .mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const values = { url: "http://localhost:1234/v1", apiKey: "", model: "m" };
        const click = testClick(
            getOpenAISettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempOpenaiUrl: values.url,
                tempOpenaiApiKey: values.apiKey,
                tempOpenaiModel: values.model,
                tempOpenaiMaxTokens: undefined,
                onOpenaiUrlChange: vi.fn(),
                onOpenaiApiKeyChange: vi.fn(),
                onOpenaiModelChange: vi.fn(),
                onOpenaiMaxTokensChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        await click();

        // A local server here is not necessarily Ollama.
        expect(notices.at(-1)).toBe(
            "Test failed: couldn't reach the server at http://localhost:1234/v1. Check the server URL and that the server is running."
        );
        spy.mockRestore();
    });

    it("Gemini: a host name that does not resolve points to the internet connection", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi
            .spyOn(GeminiClient.prototype, "embedText")
            .mockRejectedValue(new Error("net::ERR_NAME_NOT_RESOLVED"));
        const values = { apiKey: "key", model: "gemini-embedding-001" };
        const click = testClick(
            getGeminiSettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempGeminiApiKey: values.apiKey,
                tempGeminiModel: values.model,
                onGeminiApiKeyChange: vi.fn(),
                onGeminiModelChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        await click();

        expect(notices.at(-1)).toBe(
            "Test failed: couldn't reach the Gemini server. Check your internet connection."
        );
        spy.mockRestore();
    });

    it("Gemini: a refused connection does not mention Ollama", async () => {
        notices.length = 0;
        durations.length = 0;
        const spy = vi
            .spyOn(GeminiClient.prototype, "embedText")
            .mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const values = { apiKey: "key", model: "gemini-embedding-001" };
        const click = testClick(
            getGeminiSettingBuilders({
                settings: {} as SimilarNotesSettings,
                tempGeminiApiKey: values.apiKey,
                tempGeminiModel: values.model,
                onGeminiApiKeyChange: vi.fn(),
                onGeminiModelChange: vi.fn(),
                onRender: vi.fn(),
                getTempValues: () => values,
            })
        );

        await click();

        expect(notices.at(-1)).toBe(
            "Test failed: couldn't reach the Gemini server. Check your internet connection."
        );
        spy.mockRestore();
    });
});
