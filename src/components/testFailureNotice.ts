import { describeSearchFailure, isNoConnectionError } from "@/utils/errorHandling";

/**
 * The Notice for a failed "Test connection" (OpenAI-compatible and Gemini):
 * the cause in the words the search failure notice uses when it is one we
 * know (rejected key, missing model, limit reached), otherwise the error as
 * it came. The clients' own testConnection() answers false for every
 * failure, so the Test buttons do not use it.
 *
 * `unreachable` is the sentence for a request that reached no server: the
 * connection was refused, the host name did not resolve, or there was no
 * network (isNoConnectionError). The search notice cannot tell which provider
 * failed and names Ollama; the Test button knows its server, so each caller
 * says which one it tried.
 */
export function testFailureNoticeText(error: unknown, unreachable?: string): string {
    if (unreachable && isNoConnectionError(error)) {
        return `Test failed: ${unreachable}`;
    }
    const cause = describeSearchFailure(error);
    if (cause) return `Test failed: ${cause}`;
    const message = error instanceof Error ? error.message : String(error);
    return `Test failed. ${message}`;
}
