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
import { describeIndexFailure, loadFailureNotices, searchFailureNoticeText } from "@/utils/errorHandling";
import { GeminiEmbeddingProvider } from "../GeminiEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";

beforeEach(() => {
    request.mockReset();
    notices.length = 0;
    loadFailureNotices.reset();
});

// What the "Current model" line in the settings shows after a failed load.
async function openaiLoadFailure(url: string, netError: string): Promise<string | null> {
    request.mockRejectedValue(new Error(netError));
    const provider = new OpenAIEmbeddingProvider({ url, apiKey: "sk-x", model: "m" });
    let line: string | null = null;
    provider.getModelError$().subscribe((e) => (line = e));
    await expect(provider.loadModel("m")).rejects.toThrow(netError);
    return line;
}

const URL_AND_SERVER = (url: string) =>
    `couldn't reach the server at ${url}. Check the server URL and that the server is running.`;

// A model load that reached no server. With an address the user typed (a
// self-hosted server, a typo) the internet connection is not what to check:
// the load says what the Test button on the same screen says.
describe("a model load that reaches no server says what to check", () => {
    test.each([
        ["https://api.opnai.com/v1", "net::ERR_NAME_NOT_RESOLVED"],
        ["http://192.168.0.9:1234/v1", "net::ERR_ADDRESS_UNREACHABLE"],
        ["http://192.168.0.9:1234/v1", "net::ERR_CONNECTION_TIMED_OUT"],
        ["http://localhost:1234/v1", "net::ERR_CONNECTION_REFUSED"],
    ])("OpenAI-compatible server at %s (%s): the URL and the server", async (url, netError) => {
        expect(await openaiLoadFailure(url, netError)).toBe(URL_AND_SERVER(url));
        expect(notices).toEqual([
            `Similar Notes: Failed to load OpenAI model: ${URL_AND_SERVER(url)}`,
        ]);
    });

    test.each(["https://api.openai.com/v1", "https://api.openai.com/v1/"])(
        "OpenAI's own address (%s): the internet connection",
        async (url) => {
            expect(await openaiLoadFailure(url, "net::ERR_NAME_NOT_RESOLVED")).toBe(
                "couldn't reach the OpenAI server. Check your internet connection."
            );
        }
    );

    test("Gemini: the internet connection", async () => {
        request.mockRejectedValue(new Error("net::ERR_INTERNET_DISCONNECTED"));
        const provider = new GeminiEmbeddingProvider({ apiKey: "k", model: "gemini-embedding-001" });
        let line: string | null = null;
        provider.getModelError$().subscribe((e) => (line = e));
        await expect(provider.loadModel("gemini-embedding-001")).rejects.toThrow();
        expect(line).toBe("couldn't reach the Gemini server. Check your internet connection.");
    });

    test("a server that answered with an error is not called unreachable", async () => {
        request.mockResolvedValue({ status: 500, text: "down", json: {} });
        const provider = new OpenAIEmbeddingProvider({
            url: "http://192.168.0.9:1234/v1",
            apiKey: "",
            model: "m",
        });
        let line: string | null = null;
        provider.getModelError$().subscribe((e) => (line = e));
        await expect(provider.loadModel("m")).rejects.toThrow();
        expect(line).toBe("the model server had an error (500). Wait a moment and try again.");
    });
});

describe("a search that reaches no server names the same cause", () => {
    test("OpenAI-compatible server at a typed address", async () => {
        request.mockResolvedValueOnce({
            status: 200,
            text: "",
            json: { data: [{ embedding: [0.1, 0.2] }] },
        });
        const url = "http://192.168.0.9:1234/v1";
        const provider = new OpenAIEmbeddingProvider({ url, apiKey: "", model: "m" });
        await provider.loadModel("m");
        request.mockRejectedValue(new Error("net::ERR_ADDRESS_UNREACHABLE"));
        const error = await provider.embedText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            `Similar Notes: search failed: ${URL_AND_SERVER(url)}`
        );
    });
});

// Indexing a note embeds its chunks in one request, on a path of its own.
describe("indexing a note that reaches no server names the same cause", () => {
    test("OpenAI-compatible server at a typed address", async () => {
        request.mockResolvedValueOnce({
            status: 200,
            text: "",
            json: { data: [{ index: 0, embedding: [0.1, 0.2] }] },
        });
        const url = "http://192.168.0.9:1234/v1";
        const provider = new OpenAIEmbeddingProvider({ url, apiKey: "", model: "m" });
        await provider.loadModel("m");
        request.mockRejectedValue(new Error("net::ERR_ADDRESS_UNREACHABLE"));
        const error = await provider.embedTexts(["one", "two"]).catch((e: unknown) => e);
        expect(describeIndexFailure(error)).toBe(URL_AND_SERVER(url));
    });

    test("Gemini", async () => {
        request.mockResolvedValueOnce({
            status: 200,
            text: "",
            json: { embedding: { values: [0.1, 0.2] } },
        });
        const provider = new GeminiEmbeddingProvider({ apiKey: "k", model: "m" });
        await provider.loadModel("m");
        request.mockRejectedValue(new Error("net::ERR_INTERNET_DISCONNECTED"));
        const error = await provider.embedTexts(["one", "two"]).catch((e: unknown) => e);
        expect(describeIndexFailure(error)).toBe(
            "couldn't reach the Gemini server. Check your internet connection."
        );
    });
});

// While the server stays unreachable every note opened starts the load again
// and every one of those loads fails the same way.
describe("the retries of an unreachable load share one Notice a minute", () => {
    const url = "http://192.168.0.9:1234/v1";
    const NOTICE = `Similar Notes: Failed to load OpenAI model: ${URL_AND_SERVER(url)}`;

    // The plugin's load, as main.ts runs it: begin, load, fail with a retry.
    function plugin() {
        const gate = new ModelLoadGate({ setWaiting: () => {} });
        const provider = new OpenAIEmbeddingProvider({ url, apiKey: "", model: "m" });
        const load = async (): Promise<void> => {
            const id = gate.begin();
            try {
                await provider.loadModel("m");
                gate.finish(id);
            } catch (error) {
                gate.fail(error, "openai", load, id);
            }
        };
        return { gate, load };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    test("three notes opened while the server is down: one Notice", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_TIMED_OUT"));
        const { gate, load } = plugin();
        await load();
        expect(notices).toEqual([NOTICE]);
        for (let i = 0; i < 3; i++) {
            gate.noteOpened();
            await settle();
        }
        expect(request).toHaveBeenCalledTimes(4);
        expect(notices).toEqual([NOTICE]);
    });

    test("a retry that fails for another reason shows its Notice at once", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_TIMED_OUT"));
        const { gate, load } = plugin();
        await load();
        request.mockResolvedValue({ status: 401, text: '{"error":{}}', json: {} });
        gate.noteOpened();
        await settle();
        expect(notices).toEqual([
            NOTICE,
            "Similar Notes: Failed to load OpenAI model: the provider couldn't authenticate the request. Check your API key in settings.",
        ]);
    });

    test("a load the user asks for (Apply, reindex) always shows its Notice", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_TIMED_OUT"));
        const { load } = plugin();
        await load();
        await load();
        expect(notices).toEqual([NOTICE, NOTICE]);
    });

    test("a load the user asks for after a retry still shows its Notice", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_TIMED_OUT"));
        const { gate, load } = plugin();
        await load();
        gate.noteOpened();
        await settle();
        expect(notices).toEqual([NOTICE]);
        await load();
        expect(notices).toEqual([NOTICE, NOTICE]);
    });

    test("a minute later the retry's Notice shows again", async () => {
        vi.useFakeTimers();
        try {
            request.mockRejectedValue(new Error("net::ERR_CONNECTION_TIMED_OUT"));
            const { gate, load } = plugin();
            await load();
            vi.advanceTimersByTime(61_000);
            gate.noteOpened();
            await vi.advanceTimersByTimeAsync(0);
            expect(notices).toEqual([NOTICE, NOTICE]);
        } finally {
            vi.useRealTimers();
        }
    });
});
