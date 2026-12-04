import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";

/**
 * How long a model provider request (Ollama, OpenAI, Gemini, Hugging Face)
 * may go without an answer before it fails.
 *
 * Obsidian's requestUrl has no timeout of its own: in a running desktop app a
 * request to a server that accepted the connection but never answered, or
 * that sent headers and then stalled, was still pending after more than five
 * minutes. One embedding call that never settles stops the whole indexing
 * queue until restart (indexing-status spec §4.8), so a stalled server must
 * become a failure the normal retry path can handle.
 *
 * The value is deliberately generous: a working server answers in seconds,
 * and loading a model on a slow machine takes tens of seconds. The goal is
 * to recover from a stall, not to answer faster.
 */
export const PROVIDER_REQUEST_TIMEOUT_MS = 300_000;

export class ProviderRequestTimeoutError extends Error {
    constructor(url: string, timeoutMs: number) {
        // Only origin + path: query strings may carry an API key (Gemini).
        super(`Request timed out after ${Math.round(timeoutMs / 1000)}s without an answer: ${stripQuery(url)}`);
        this.name = "ProviderRequestTimeoutError";
    }
}

function stripQuery(url: string): string {
    const q = url.indexOf("?");
    return q === -1 ? url : url.slice(0, q);
}

/**
 * requestUrl that rejects with ProviderRequestTimeoutError when no answer
 * arrives within timeoutMs. requestUrl cannot be aborted, so the underlying
 * request is left to end on its own; only the caller stops waiting.
 */
export function requestUrlWithTimeout(
    param: RequestUrlParam,
    timeoutMs: number = PROVIDER_REQUEST_TIMEOUT_MS
): Promise<RequestUrlResponse> {
    let timer: number | undefined;
    const timedOut = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => {
            reject(new ProviderRequestTimeoutError(param.url, timeoutMs));
        }, timeoutMs);
    });
    // Race the awaited value, not requestUrl's promise object (its json/text
    // accessors are read off the resolved response).
    return Promise.race([Promise.resolve(requestUrl(param)), timedOut]).finally(() => {
        window.clearTimeout(timer);
    });
}
