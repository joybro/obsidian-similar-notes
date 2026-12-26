import type { SimilarNotesSettings } from "@/application/SettingsService";
import { isSameServer, serverOf } from "@/utils/serverOf";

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
    return !isSameServer(url, saved.openaiUrl);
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
