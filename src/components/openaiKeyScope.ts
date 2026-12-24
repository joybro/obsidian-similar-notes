import type { SimilarNotesSettings } from "@/application/SettingsService";
import { DEFAULT_OPENAI_URL } from "@/domain/service/missingApiKey";

/** Null when the address names no http(s) server ("localhost:1234" reads as a scheme). */
function serverOf(url: string | undefined): URL | null {
    try {
        const server = new URL(url || DEFAULT_OPENAI_URL);
        return /^https?:$/.test(server.protocol) ? server : null;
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
    const origin = serverOf(url)?.origin;
    return origin === undefined || origin !== serverOf(saved.openaiUrl)?.origin;
}

/**
 * The key field's description while the saved key is withheld, else null. It names the
 * server the key was saved for by host and port only: a login, path or query
 * of the saved address stays out of the screen, as in the confirmation dialog.
 */
export function withheldKeyDescription(...[settings, url, keyEdited]: Parameters<typeof isSavedKeyWithheld>): string | null {
    if (!isSavedKeyWithheld(settings, url, keyEdited)) return null;
    const saved = serverOf(settings.openaiUrl);
    let name = saved?.host ?? "another server";
    // Same host and port over another scheme: the host alone would name both.
    if (saved && saved.host === serverOf(url)?.host) name = saved.origin;
    return `Your saved key is for ${name}, so it is not sent to this server. Apply Changes removes it. Enter a key if this server needs one.`;
}
