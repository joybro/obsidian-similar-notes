import { DEFAULT_OPENAI_URL } from "@/domain/service/missingApiKey";

/** Null when the address names no http(s) server ("localhost:1234" reads as a scheme). */
export function serverOf(url: string | undefined): URL | null {
    try {
        const server = new URL(url || DEFAULT_OPENAI_URL);
        return /^https?:$/.test(server.protocol) ? server : null;
    } catch {
        return null;
    }
}

/** Whether two OpenAI-compatible addresses (empty = OpenAI) name one server. */
export function isSameServer(a: string | undefined, b: string | undefined): boolean {
    if (a === b) return true;
    const origin = serverOf(a)?.origin;
    return origin !== undefined && origin === serverOf(b)?.origin;
}
