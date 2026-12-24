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

import { Subject } from "rxjs";
import { ModelLoadGate } from "@/application/ModelLoadGate";
import { describeSearchFailure, loadFailureNotices, searchFailureNoticeText } from "@/utils/errorHandling";
import { GeminiEmbeddingProvider } from "../GeminiEmbeddingProvider";
import { OpenAIEmbeddingProvider } from "../OpenAIEmbeddingProvider";
import { TextSearchService } from "../TextSearchService";

beforeEach(() => {
    request.mockReset();
    notices.length = 0;
    loadFailureNotices.reset();
});

const URL = "http://192.168.0.9:1234/v1";
const ANSWER = { status: 200, json: { data: [{ index: 0, embedding: [1, 0] }] } };
const ROWS = [
    { chunk: { path: "a.md", title: "a", content: "x", chunkIndex: 0, embedding: [1, 0] }, score: 0.9 },
];

// The plugin's load as main.ts runs it (begin, load, fail with a retry), and
// the text search of the semantic search modal and the `;;` link suggest.
function plugin(provider: OpenAIEmbeddingProvider | GeminiEmbeddingProvider, name: string) {
    const gate = new ModelLoadGate({ setWaiting: () => {} });
    // The index is opened only after a load that worked (main.ts init).
    let indexOpen = false;
    const load = async (): Promise<void> => {
        const id = gate.begin();
        indexOpen = false;
        try {
            await provider.loadModel("m");
            indexOpen = true;
            gate.finish(id);
        } catch (error) {
            gate.fail(error, name, load, id);
        }
    };
    const repo = {
        findSimilarChunks: async () => {
            if (!indexOpen) throw new Error("OramaWorker not initialized");
            return ROWS;
        },
        getByPath: async () => [],
    };
    const search = new TextSearchService(repo as never, provider as never);
    gate.guarding(search);
    return { gate, load, search };
}
const openai = () => plugin(new OpenAIEmbeddingProvider({ url: URL, apiKey: "", model: "m" }), "openai");

// The panel holds "Couldn't reach the model server" after such a load. A
// search from the modal or `;;` is the same model's problem: it names the
// same cause, and once the server answers again it works, as opening a note
// does.
describe("a text search after a model load that reached no server", () => {
    test("server still down: the search names the server, not the model settings", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const { load, search } = openai();
        await load();
        const error = await search.findSimilarNotesFromText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            `Similar Notes: search failed: couldn't reach the server at ${URL}. Check the server URL and that the server is running.`
        );
    });

    test("Gemini with no connection: the search names the internet connection", async () => {
        request.mockRejectedValue(new Error("net::ERR_NAME_NOT_RESOLVED"));
        const { load, search } = plugin(
            new GeminiEmbeddingProvider({ apiKey: "k", model: "m" }),
            "gemini"
        );
        await load();
        const error = await search.findSimilarNotesFromText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            "Similar Notes: search failed: couldn't reach the Gemini server. Check your internet connection."
        );
    });

    test("server back: the search loads the model again and returns results", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const { load, search } = openai();
        await load();
        request.mockResolvedValue(ANSWER);
        const result = await search.findSimilarNotesFromText("query");
        expect(result.similarNotes.map((n) => n.path)).toEqual(["a.md"]);
    });

    test("a search while a note-open retry is still loading waits for it", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const { gate, load, search } = openai();
        await load();
        let answer: (value: unknown) => void = () => {};
        request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        gate.noteOpened();
        const pending = search.findSimilarNotesFromText("query");
        request.mockResolvedValue(ANSWER);
        answer(ANSWER);
        expect((await pending).similarNotes.map((n) => n.path)).toEqual(["a.md"]);
    });

    test("the searches while the server is down add no load Notice within the minute", async () => {
        request.mockRejectedValue(new Error("net::ERR_CONNECTION_REFUSED"));
        const { load, search } = openai();
        await load();
        for (let i = 0; i < 3; i++) {
            await search.findSimilarNotesFromText("query").catch(() => {});
        }
        expect(notices).toHaveLength(1);
        // Each search tried the load once more.
        expect(request).toHaveBeenCalledTimes(4);
    });

    test("a loaded model: the search starts no load", async () => {
        request.mockResolvedValue(ANSWER);
        const { load, search } = openai();
        await load();
        request.mockClear();
        await search.findSimilarNotesFromText("query");
        // One request: the query's embedding.
        expect(request).toHaveBeenCalledTimes(1);
    });

    test("a server that failed by itself: the search loads again, and names that cause until it works", async () => {
        request.mockResolvedValue({ status: 503, text: "", json: {} });
        const { load, search } = openai();
        await load();
        const error = await search.findSimilarNotesFromText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            "Similar Notes: search failed: the model server had an error (503). Wait a moment and try again."
        );
        request.mockResolvedValue(ANSWER);
        const result = await search.findSimilarNotesFromText("query");
        expect(result.similarNotes.map((n) => n.path)).toEqual(["a.md"]);
    });

    test("a load that failed for another reason is not started again by a search", async () => {
        request.mockResolvedValue({ status: 404, text: '{"error":{}}', json: {} });
        const { load, search } = openai();
        await load();
        request.mockClear();
        await search.findSimilarNotesFromText("query").catch(() => {});
        expect(request).not.toHaveBeenCalled();
    });

    test("a load the user started is not waited for: the search fails at once", async () => {
        let answer: (value: unknown) => void = () => {};
        request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        const { load, search } = openai();
        const loading = load();
        const outcome = await Promise.race([
            search.findSimilarNotesFromText("query").then(
                () => "searched",
                () => "failed"
            ),
            new Promise((resolve) => setTimeout(() => resolve("waited"), 20)),
        ]);
        expect(outcome).not.toBe("waited");
        answer(ANSWER);
        await loading;
    });

    test("a failed download of the built-in model is not started again by a search", async () => {
        const gate = new ModelLoadGate({ setWaiting: () => {} });
        const retry = vi.fn(async () => {});
        gate.fail(new Error("Failed to fetch"), "builtin", retry, gate.begin());
        await expect(gate.readyForSearch()).rejects.toSatisfy(
            (error) =>
                searchFailureNoticeText(error) ===
                "Similar Notes: search failed: couldn't download the model. Check your connection, then open a note to try again."
        );
        expect(retry).not.toHaveBeenCalled();
        // Opening a note still does.
        gate.noteOpened();
        expect(retry).toHaveBeenCalledTimes(1);
    });
});

// The server answered and refused: a search does not start the load again (it
// would spend more of a limit, or fail the same way), but says why there is
// no model instead of the general "Check your model settings".
describe("a text search after a model load the server refused", () => {
    test.each([
        [429, "{}", "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then click the Similar Notes icon in the status bar and choose Retry."],
        [429, '{"error":{"code":"rate_limit_exceeded"}}', "OpenAI's rate limit was reached. Wait a moment, then click the Similar Notes icon in the status bar and choose Retry."],
        [401, "{}", "the provider couldn't authenticate the request. Check your API key in settings."],
        [418, "{}", null],
    ])("%i %s: the load's cause, no new request; Retry brings the search back", async (status, text, cause) => {
        request.mockResolvedValue({ status, text, json: {} });
        const { gate, load, search } = openai();
        await load();
        const sent = request.mock.calls.length;
        const error: unknown = await search.findSimilarNotesFromText("query").catch((e: unknown) => e);
        expect(searchFailureNoticeText(error)).toBe(
            cause
                ? `Similar Notes: search failed: ${cause}`
                : "Similar Notes: search failed. Check your model settings and try again."
        );
        gate.noteOpened();
        expect(request).toHaveBeenCalledTimes(sent);

        // Retry in the status bar menu, or a changed setting, loads again.
        request.mockResolvedValue(ANSWER);
        await load();
        expect((await search.findSimilarNotesFromText("query")).similarNotes).toHaveLength(1);
    });
});

// The first minutes after an install: the built-in model is on its way.
describe("a text search while the model is not ready yet", () => {
    const notice = (gate: ModelLoadGate) =>
        gate.readyForSearch().then(() => "searched", searchFailureNoticeText);

    test("says loading, then downloading once the panel does, and runs when the load ends", async () => {
        vi.useFakeTimers();
        try {
            const progress$ = new Subject<number>();
            const gate = new ModelLoadGate({ setWaiting: () => {} }, 2000);
            gate.watch(progress$);
            const load = gate.begin();
            progress$.next(5);
            expect(await notice(gate)).toBe(
                "Similar Notes: search failed: the model is still loading. Try again in a moment."
            );
            vi.advanceTimersByTime(2000);
            expect(await notice(gate)).toBe(
                "Similar Notes: search failed: the model is still being downloaded. Try again when it's ready."
            );
            gate.finish(load);
            expect(await notice(gate)).toBe("searched");
        } finally {
            vi.useRealTimers();
        }
    });

    // Chromium and WebKit word a failed download differently.
    test.each(["Failed to fetch", "Load failed"])("%s: the download failed; opening a note starts it again and the search waits for it", async (message) => {
        const gate = new ModelLoadGate({ setWaiting: () => {} });
        const retry = async (): Promise<void> => {
            const load = gate.begin();
            await Promise.resolve();
            gate.finish(load);
        };
        gate.fail(new Error(message), "builtin", retry, gate.begin());
        expect(await notice(gate)).toContain("couldn't download the model.");
        gate.noteOpened();
        expect(await notice(gate)).toBe("searched");
    });
});

describe("describeSearchFailure for an Ollama server that is not running", () => {
    test("the provider's own connect error names Ollama", () => {
        expect(
            describeSearchFailure(new Error("Cannot connect to Ollama server at http://localhost:11434"))
        ).toBe("couldn't reach the model server. If you use Ollama, check that it's running.");
    });
});
