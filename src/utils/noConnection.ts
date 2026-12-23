/**
 * Chromium's errors for a request that got no answer because the connection
 * could not be made: nothing listening, a host name that does not resolve
 * (also what a network without internet gives), no network at all, no route,
 * a network that changed under the request, or a connect that timed out.
 * Obsidian's requestUrl rejects with these names in the message on desktop.
 */
const NO_CONNECTION =
    /net::ERR_(?:CONNECTION_REFUSED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|NETWORK_CHANGED|CONNECTION_TIMED_OUT)\b/;

/** True when the request failed before any server answered (see NO_CONNECTION). */
export function isNoConnectionError(error: unknown): boolean {
    return error instanceof Error && NO_CONNECTION.test(error.message);
}

interface WithAdvice {
    unreachableAdvice?: string;
}

/**
 * Mark a no-connection error with what the user should check, in the words of
 * the client that made the request. Only the client knows whether it called a
 * fixed host (OpenAI, Gemini: the internet connection is what to check) or an
 * address the user typed (the address and the server are). The error object
 * and its message stay as they are; any other error passes untouched.
 */
export function withUnreachableAdvice<T>(error: T, advice: string): T {
    if (isNoConnectionError(error)) {
        (error as T & WithAdvice).unreachableAdvice = advice;
    }
    return error;
}

/** The advice a client attached to a no-connection error, if any. */
export function unreachableAdvice(error: unknown): string | null {
    if (!isNoConnectionError(error)) return null;
    return (error as WithAdvice).unreachableAdvice ?? null;
}
