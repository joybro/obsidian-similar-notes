import type { EmptyReason } from "@/components/emptyStateText";
import { isDefaultOpenAIUrl } from "@/domain/service/missingApiKey";
import { limitReached, temporaryServerFailure } from "@/utils/errorHandling";
import { isNoConnectionError, unreachableAdvice } from "@/utils/noConnection";

type UnreachableCheck = Extract<EmptyReason, { kind: "model-unreachable" }>["check"];

/**
 * What to check when a cloud or Ollama load reached no server, else null.
 * The cause is the one the load's Notice names: the OpenAI and Gemini
 * clients say whether they called a fixed host or an address the user typed
 * (unreachableAdvice); the Ollama provider throws "Cannot connect to Ollama
 * server" when its server does not answer.
 */
export function unreachableCheck(error: unknown, provider: string): UnreachableCheck | null {
    if (provider === "builtin") return null;
    if (provider === "ollama") {
        const refused =
            error instanceof Error && error.message.includes("Cannot connect to Ollama server");
        return refused || isNoConnectionError(error) ? "ollama" : null;
    }
    if (!isNoConnectionError(error)) return null;
    return unreachableAdvice(error)?.check ?? "internet";
}

export interface ServerFailureContext {
    /** The provider setting (builtin, ollama, openai, gemini). */
    provider: string;
    /** The OpenAI server URL setting; undefined is OpenAI's own address. */
    openaiUrl?: string;
    /** What failed: the model load, or the embedding of the open note. */
    scope: "load" | "note";
}

/**
 * The panel line for a failure of the model server that the model settings
 * are not to blame for, else null: no server was reached, the server failed
 * by itself, or it refused for a rate or usage limit (panel-empty-states
 * spec). The load and a single note share it, so the same cause reads the
 * same in both.
 */
export function serverFailureReason(
    error: unknown,
    { provider, openaiUrl, scope }: ServerFailureContext
): EmptyReason | null {
    const check = unreachableCheck(error, provider);
    if (check) return { kind: "model-unreachable", check };
    const cause = temporaryServerFailure(error)?.cause;
    if (cause) return { kind: "model-server-failed", cause };
    const limit = limitReached(error);
    return limit
        ? { kind: "limit-reached", limit, server: serverName(provider, openaiUrl), scope }
        : null;
}

/**
 * Whose limit it is. A server at an address the user typed is not OpenAI,
 * and neither is Ollama: it has no name we know.
 */
function serverName(provider: string, openaiUrl: string | undefined): "OpenAI" | "Gemini" | null {
    if (provider === "gemini") return "Gemini";
    return provider === "openai" && isDefaultOpenAIUrl(openaiUrl) ? "OpenAI" : null;
}
