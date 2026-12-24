import type { SimilarNotesSettings } from "@/application/SettingsService";
import { DEFAULT_OPENAI_URL } from "@/domain/service/missingApiKey";

/** Null when the address names no http(s) server ("localhost:1234" reads as a scheme). */
function originOf(url: string | undefined): string | null {
    try {
        const { protocol, origin } = new URL(url || DEFAULT_OPENAI_URL);
        return /^https?:$/.test(protocol) ? origin : null;
    } catch {
        return null;
    }
}

/**
 * Whether the saved API key must stay out of the server being set up: the
 * address points to another server than the one the key was saved for, and the
 * user has not typed in the key field since. The key of one service would
 * otherwise go to another, over plain http for most local servers
 * (model-apply-confirmation spec, "The API key belongs to its server").
 */
export function isSavedKeyWithheld(
    saved: Pick<SimilarNotesSettings, "openaiUrl" | "openaiApiKey">,
    url: string | undefined,
    keyEdited: boolean
): boolean {
    if (keyEdited || !saved.openaiApiKey || url === undefined || url === saved.openaiUrl) return false;
    const origin = originOf(url);
    return origin === null || origin !== originOf(saved.openaiUrl);
}
