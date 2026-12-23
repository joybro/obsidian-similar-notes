import { describeSearchFailure, temporaryServerFailure } from "@/utils/errorHandling";

/**
 * The Notice for a failed "Test connection" (OpenAI-compatible and Gemini):
 * the cause in the words the search failure notice uses when it is one we
 * know (rejected key, missing model, limit reached, no server reached),
 * otherwise the error as it came. The clients' own testConnection() answers
 * false for every failure, so the Test buttons do not use it.
 *
 * Unlike a search, a server's own error (5xx) is shown as it came: Test is
 * where the user reads what the server says. A timeout has no answer to show.
 *
 * For a request that reached no server, the client that made it says what to
 * check (withUnreachableAdvice), so the Test button, the model load and a
 * search name the same cause.
 */
export function testFailureNoticeText(error: unknown): string {
    const temporary = temporaryServerFailure(error);
    const cause = temporary?.cause === "timeout" ? temporary.text : describeSearchFailure(error);
    if (cause) return `Test failed: ${cause}`;
    const message = error instanceof Error ? error.message : String(error);
    return `Test failed. ${message}`;
}
