import type { SimilarNotesSettings } from "@/application/SettingsService";

/**
 * Whether embedding a text sends it to a service the user may not run
 * themselves. An `openai` provider pointed at a local server counts as cloud:
 * the URL is not inspected (frontmatter-exclusion spec §2.1).
 */
export function isCloudProvider(provider: SimilarNotesSettings["modelProvider"]): boolean {
    return provider === "openai" || provider === "gemini";
}
