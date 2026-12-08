/** The cloud providers that need an API key from the user. */
export type KeyedProviderName = "OpenAI" | "Gemini";

/** OpenAI's own API; any other URL is an OpenAI-compatible server. */
export const DEFAULT_OPENAI_URL = "https://api.openai.com/v1";

/**
 * Thrown by a cloud provider's loadModel before any request when it has no
 * API key. The panel asks for the key instead of reporting a failed load
 * (panel-empty-states spec, `needs-api-key`).
 */
export class MissingApiKeyError extends Error {
    constructor(readonly provider: KeyedProviderName) {
        super(`No ${provider} API key`);
        this.name = "MissingApiKeyError";
    }
}

export function hasApiKey(apiKey: string | undefined): boolean {
    return (apiKey ?? "").trim() !== "";
}

/**
 * Whether the OpenAI provider talks to OpenAI itself. An OpenAI-compatible
 * server at another URL (e.g. a local one) may need no key, so only the
 * default URL makes a key required.
 */
export function isDefaultOpenAIUrl(url: string | undefined): boolean {
    const trimmed = (url ?? "").trim().replace(/\/+$/, "");
    return trimmed === "" || trimmed === DEFAULT_OPENAI_URL;
}
