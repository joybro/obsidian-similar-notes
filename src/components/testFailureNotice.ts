import { describeSearchFailure } from "@/utils/errorHandling";

/**
 * The Notice for a failed "Test connection" (OpenAI-compatible and Gemini):
 * the cause in the words the search failure notice uses when it is one we
 * know (rejected key, missing model, server not reachable, limit reached),
 * otherwise the error as it came. The clients' own testConnection() answers
 * false for every failure, so the Test buttons do not use it.
 */
export function testFailureNoticeText(error: unknown): string {
    const cause = describeSearchFailure(error);
    if (cause) return `Test failed: ${cause}`;
    const message = error instanceof Error ? error.message : String(error);
    return `Test failed. ${message}`;
}
