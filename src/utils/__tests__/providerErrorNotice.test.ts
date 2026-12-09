import { describe, expect, test, vi } from "vitest";
import { Subject } from "rxjs";

const notices = vi.hoisted(() => [] as string[]);

vi.mock("obsidian", () => ({
    Notice: class {
        constructor(message: string) {
            notices.push(message);
        }
    },
}));

import {
    handleEmbeddingLoadError,
    handleEmbeddingRuntimeError,
    TRANSFORMERS_ERROR_PATTERNS,
} from "../errorHandling";

// What an OpenAI-compatible server answers to a model it doesn't know.
const RAW_400 = new Error(
    'Failed to generate embedding: 400. {"error":{"message":"model \\"nope\\" not supported","type":"invalid_request_error"}}'
);

describe("provider failure Notices carry no raw response", () => {
    test("a model that fails to load", () => {
        notices.length = 0;
        const errors = new Subject<string | null>();
        const emitted: (string | null)[] = [];
        errors.subscribe((e) => emitted.push(e));

        expect(() =>
            handleEmbeddingLoadError(RAW_400, {
                providerName: "OpenAI",
                errorSubject: errors,
            })
        ).toThrow(RAW_400);
        expect(notices).toEqual([
            "Similar Notes: Failed to load OpenAI model: HTTP 400. Check the model in Settings.",
        ]);
        expect(emitted).toEqual(["HTTP 400. Check the model in Settings."]);
    });

    test("a provider pattern still wins", () => {
        notices.length = 0;
        expect(() =>
            handleEmbeddingLoadError(
                new Error("Could not locate file: onnx/model.onnx"),
                {
                    providerName: "Transformers",
                    errorSubject: new Subject(),
                    customPatterns: TRANSFORMERS_ERROR_PATTERNS,
                }
            )
        ).toThrow();
        expect(notices[0]).toContain("No ONNX weights found for this model.");
    });

    test("a runtime failure", () => {
        notices.length = 0;
        handleEmbeddingRuntimeError(RAW_400, {
            providerName: "Ollama-runtime-test",
            errorSubject: new Subject(),
        });
        expect(notices).toEqual([
            "Similar Notes: Ollama-runtime-test error: HTTP 400. Check the model in Settings.",
        ]);
    });
});
