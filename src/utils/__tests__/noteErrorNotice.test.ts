import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Each Notice keeps its current text; setMessage replaces it.
const notices = vi.hoisted(() => [] as { text: string }[]);

vi.mock("obsidian", () => ({
    Notice: class {
        private entry: { text: string };
        constructor(message: string) {
            this.entry = { text: message };
            notices.push(this.entry);
        }
        setMessage(message: string) {
            this.entry.text = message;
            return this;
        }
    },
}));

import {
    describeIndexFailure,
    noteFailureNotices,
    showNoteErrorNotice,
} from "../errorHandling";

// What an OpenAI-compatible server answers to a model it doesn't know.
const RAW_400 = new Error(
    'Failed to generate embeddings: 400. {"error":{"message":"model \\"nope\\" not supported","type":"invalid_request_error","param":null,"code":null}}'
);

describe("showNoteErrorNotice", () => {
    beforeEach(() => {
        notices.length = 0;
        noteFailureNotices.reset();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-09T05:00:00Z"));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test("one failing note is named, with a reason that has no raw response", () => {
        showNoteErrorNotice("folder/a.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
        ]);
    });

    test("says indexing tries again by itself, but not for a failure nothing retries", () => {
        const error = new Error("Failed to generate embedding: 503. busy");
        showNoteErrorNotice("a.md", error, true);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': the model server had an error (503). Trying again in a moment.",
        ]);
        noteFailureNotices.reset();
        notices.length = 0;
        showNoteErrorNotice("a.md", error);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': the model server had an error (503). Wait a moment and try again.",
        ]);
    });

    // The open note's own search fails first, then indexing meets the same failure.
    test("the open note and indexing share one Notice for one server failure", () => {
        const error = new Error("Failed to generate embedding: 503. busy");
        showNoteErrorNotice("a.md", error);
        showNoteErrorNotice("b.md", error, true);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Couldn't index 2 notes: the model server had an error (503). Trying again in a moment.",
        ]);
    });

    test("indexing the open note itself changes the Notice to what happens next", () => {
        const error = new Error("Failed to generate embedding: 503. busy");
        showNoteErrorNotice("a.md", error);
        showNoteErrorNotice("a.md", error, true);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': the model server had an error (503). Trying again in a moment.",
        ]);
    });

    // While the server keeps failing, indexing tries a few more notes each
    // minute (NoteIndexingLoop), for hours when a daily limit is used up.
    test("an outage indexing waits out is one Notice, and a later one shows again", () => {
        const error = new Error("Failed to generate embeddings: 429. RESOURCE_EXHAUSTED");
        for (let minute = 0; minute < 60; minute++) {
            showNoteErrorNotice(`n${minute}.md`, error, true);
            vi.advanceTimersByTime(65_000);
        }
        expect(notices).toHaveLength(1);
        vi.advanceTimersByTime(120_000);
        showNoteErrorNotice("later.md", error, true);
        expect(notices).toHaveLength(2);
        expect(notices[1].text).toContain("'later.md'");
    });

    test.each([false, true])("(control) a failure waiting cannot fix still shows once a minute (from indexing: %s)", (retried) => {
        for (let minute = 0; minute < 3; minute++) {
            showNoteErrorNotice(`n${minute}.md`, RAW_400, retried);
            vi.advanceTimersByTime(65_000);
        }
        expect(notices).toHaveLength(3);
    });

    test("the same failure on four notes is one Notice that counts them", () => {
        for (const path of ["a.md", "b.md", "folder/c.md", "d.md"]) {
            showNoteErrorNotice(path, RAW_400);
            vi.advanceTimersByTime(100);
        }
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Couldn't index 4 notes: HTTP 400. Check the model in Settings.",
        ]);
        expect(notices[0].text).not.toContain("{");
    });

    test("a different failure still gets its own Notice", () => {
        showNoteErrorNotice("a.md", RAW_400);
        showNoteErrorNotice("b.md", new Error("Request timed out"));
        expect(notices).toHaveLength(2);
    });

    test("the same note failing again right away is not counted twice", () => {
        showNoteErrorNotice("a.md", RAW_400);
        showNoteErrorNotice("a.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
        ]);
    });

    test("notes failing after the Notice closed are counted in the next one after the cooldown", () => {
        showNoteErrorNotice("a.md", RAW_400);
        vi.advanceTimersByTime(10_000); // Notice closed, cooldown still on
        showNoteErrorNotice("b.md", RAW_400);
        showNoteErrorNotice("c.md", RAW_400);
        expect(notices).toHaveLength(1);
        expect(notices[0].text).toContain("'a.md'");

        vi.advanceTimersByTime(60_000);
        showNoteErrorNotice("d.md", RAW_400);
        expect(notices.map((n) => n.text)).toEqual([
            "Similar Notes: Failed to process 'a.md': HTTP 400. Check the model in Settings.",
            "Similar Notes: Couldn't index 3 notes: HTTP 400. Check the model in Settings.",
        ]);
    });
});

describe("describeIndexFailure", () => {
    test("a known pattern gives its sentence", () => {
        expect(describeIndexFailure(new Error("Failed to fetch"))).toBe(
            "Network error - check your internet connection"
        );
    });

    // What a model load or a note gets when the internet is down: the host
    // name does not resolve. The model is not what to check.
    test("a host name that does not resolve points to the connection", () => {
        expect(describeIndexFailure(new Error("net::ERR_NAME_NOT_RESOLVED"))).toBe(
            "couldn't reach the model server. Check your internet connection."
        );
    });

    test("a known status gives the search failure cause", () => {
        expect(
            describeIndexFailure(
                new Error('Failed to generate embeddings: 401. {"error":{}}')
            )
        ).toBe(
            "the provider couldn't authenticate the request. Check your API key in settings."
        );
    });

    // GeminiClient throws "Failed to generate embeddings: <status>. <body>".
    // Gemini answers some accounts with a body that says the free tier "is
    // not available"; that is not an Ollama model missing.
    test("Gemini's free tier refused in a country is not an Ollama model missing", () => {
        const error = new Error(
            'Failed to generate embeddings: 400. {"error":{"code":400,"message":"Gemini API free tier is not available in your country. Please enable billing on your project in Google AI Studio.","status":"FAILED_PRECONDITION"}}'
        );
        expect(describeIndexFailure(error)).toBe(
            "HTTP 400. Check the model in Settings."
        );
    });

    test("Gemini's free tier refused for a project is a permission failure", () => {
        const error = new Error(
            'Failed to generate embeddings: 403. {"error":{"code":403,"message":"The Gemini API free tier is not available for this project. Please set up billing to use the API.","status":"PERMISSION_DENIED"}}'
        );
        expect(describeIndexFailure(error)).toBe(
            "Permission denied - check your API key permissions"
        );
    });

    // Gemini names the model path in some refusals; the explicit
    // PERMISSION_DENIED status decides it, not the path.
    test("a Gemini refusal that names the model path is a permission failure", () => {
        const error = new Error(
            'Failed to generate embedding: 403. {"error":{"code":403,"message":"Permission denied for models/gemini-embedding-001","status":"PERMISSION_DENIED"}}'
        );
        expect(describeIndexFailure(error)).toBe(
            "Permission denied - check your API key permissions"
        );
    });

    test("a Gemini refusal without a model path is a permission failure", () => {
        const error = new Error(
            'Failed to generate embedding: 403. {"error":{"code":403,"message":"Permission denied for this project","status":"PERMISSION_DENIED"}}'
        );
        expect(describeIndexFailure(error)).toBe(
            "Permission denied - check your API key permissions"
        );
    });

    test("a Gemini model that is not found stays a missing model", () => {
        const error = new Error(
            'Failed to generate embedding: 404. {"error":{"code":404,"message":"models/gemini-embedding-001 is not found for API version v1beta, or is not supported for embedContent.","status":"NOT_FOUND"}}'
        );
        expect(describeIndexFailure(error)).toBe(
            "Model not found - check if the model ID is correct"
        );
    });

    // ProviderRequestTimeoutError puts the request URL in its message, and a
    // Gemini URL has the model path in it: a stall is not a missing model.
    test("a Gemini request that timed out is not a missing model", () => {
        const error = new Error(
            "Request timed out after 300s without an answer: https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent"
        );
        expect(describeIndexFailure(error)).not.toBe(
            "Model not found - check if the model ID is correct"
        );
    });

    test("the Ollama loader's own messages keep their Ollama sentences", () => {
        expect(
            describeIndexFailure(
                new Error("Model nomic-embed-text is not available on Ollama server")
            )
        ).toBe("Model not found - check if model is installed in Ollama");
        expect(
            describeIndexFailure(
                new Error("Cannot connect to Ollama server at http://localhost:11434")
            )
        ).toBe("Cannot connect to Ollama server - check if Ollama is running");
    });

    test("an unknown failure points to the model settings", () => {
        expect(describeIndexFailure(new Error("something odd"))).toBe(
            "Check the model in Settings."
        );
    });
});
