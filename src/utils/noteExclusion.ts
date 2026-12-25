import type { App } from "obsidian";
import { shouldExcludeFile } from "./folderExclusion";
import { shouldExcludeByFrontmatter } from "./frontmatterExclusion";

/** Resolves a note path to its parsed frontmatter (metadataCache-backed in
 * production; undefined when the file has none or the cache is cold). */
export type FrontmatterLookup = (
    path: string
) => Record<string, unknown> | undefined;

export interface NoteExclusionSettings {
    excludeFolderPatterns: string[];
    excludeFrontmatterRules: string[];
}

/** Every rule that keeps text from being indexed, as saved. */
export interface ExclusionRules extends NoteExclusionSettings {
    excludeRegexPatterns: string[];
}

export type RuleSettings = Partial<ExclusionRules> & {
    /** Set while the user types a rule: see rulesInUse. */
    rulesBeforeTyping?: ExclusionRules;
};

export const exclusionRulesOf = (settings: Partial<ExclusionRules>): ExclusionRules => ({
    excludeFolderPatterns: settings.excludeFolderPatterns ?? [],
    excludeFrontmatterRules: settings.excludeFrontmatterRules ?? [],
    excludeRegexPatterns: settings.excludeRegexPatterns ?? [],
});

/**
 * The rules a note has to pass before its text may be sent anywhere. Settings
 * are saved at every key, so while a rule is typed the saved one can be cut
 * short (`Priv` on the way from `Private/`) and let in the very notes it is
 * for. Until the typing is over the rules from before it apply as well: a rule
 * can only exclude, so both lists together exclude what either one does
 * (frontmatter-exclusion spec §2). Everything that sends note text asks this.
 */
export function rulesInUse(settings: RuleSettings): NoteExclusionSettings {
    const typed = exclusionRulesOf(settings);
    const before = settings.rulesBeforeTyping;
    if (!before) return typed;
    const both = (key: keyof NoteExclusionSettings) => [...new Set([...before[key], ...typed[key]])];
    return {
        excludeFolderPatterns: both("excludeFolderPatterns"),
        excludeFrontmatterRules: both("excludeFrontmatterRules"),
    };
}

/**
 * The lists of content patterns that take text out of a note now, each from its
 * full text (applyExclusionPatternLists), for the same reason as rulesInUse.
 */
export function contentPatternsInUse(settings: RuleSettings): string[][] {
    const typed = settings.excludeRegexPatterns ?? [];
    const before = settings.rulesBeforeTyping?.excludeRegexPatterns ?? [];
    // Patterns added after the earlier ones take out all that those did.
    if (before.every((pattern, i) => typed[i] === pattern)) return [typed];
    return [before, typed];
}

export type NoteExclusionSource = "path" | "frontmatter";

/**
 * Which exclusion mechanism removes this note from indexing, or null when the
 * note is included. Path patterns are checked first (frontmatter-exclusion
 * spec §3): cheaper, and the badge for a doubly-matched file reads "path".
 */
export function noteExclusionSource(
    path: string,
    settings: NoteExclusionSettings,
    getFrontmatter: FrontmatterLookup
): NoteExclusionSource | null {
    if (shouldExcludeFile(path, settings.excludeFolderPatterns)) {
        return "path";
    }
    if (
        shouldExcludeByFrontmatter(
            getFrontmatter(path),
            settings.excludeFrontmatterRules
        )
    ) {
        return "frontmatter";
    }
    return null;
}

export function isNoteExcluded(
    path: string,
    settings: NoteExclusionSettings,
    getFrontmatter: FrontmatterLookup
): boolean {
    return noteExclusionSource(path, settings, getFrontmatter) !== null;
}

/**
 * Path-pattern + frontmatter-rule exclusion check against the live settings
 * (rulesInUse) and metadata cache.
 */
export const noteExclusionCheck = (app: App, settingsService: { get: () => RuleSettings }) =>
    (path: string): boolean =>
        isNoteExcluded(
            path,
            rulesInUse(settingsService.get()),
            (p) => {
                const f = app.vault.getFileByPath(p);
                return f
                    ? app.metadataCache.getFileCache(f)?.frontmatter
                    : undefined;
            }
        );
