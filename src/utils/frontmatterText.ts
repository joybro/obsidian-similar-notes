import { getFrontMatterInfo, parseYaml } from "obsidian";
import { shouldExcludeByFrontmatter } from "./frontmatterExclusion";

export interface SplitNoteText {
    /** The parsed properties; undefined when the note has none. */
    frontmatter: Record<string, unknown> | undefined;
    /** The text after the frontmatter, or the whole text without one. */
    body: string;
}

/**
 * A note's frontmatter read from its text, for text the metadata cache does
 * not (yet) describe. The app marks a leading "---" block as frontmatter only
 * when its YAML parses to a mapping: a block with broken YAML, a list or a
 * bare value stays in the note. getFrontMatterInfo finds the block and
 * parseYaml is the app's own parser, so the answer follows the running app. (A
 * byte order mark before the block is the one known difference: the cache
 * skips it.)
 */
export function splitFrontmatter(text: string): SplitNoteText {
    const none = { frontmatter: undefined, body: text };
    const info = getFrontMatterInfo(text);
    if (!info.exists) return none;
    let parsed: unknown;
    try {
        parsed = parseYaml(info.frontmatter);
    } catch {
        return none;
    }
    const isMapping = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    return isMapping
        ? { frontmatter: parsed as Record<string, unknown>, body: text.slice(info.contentStart) }
        : none;
}

/**
 * Whether the note text itself matches an exclusion rule. The check before
 * text is embedded: the metadata cache has no entry for a note the app has not
 * parsed yet, and that reads the same as a note without properties
 * (frontmatter-exclusion spec §2).
 */
export function isTextExcluded(text: string, rules: string[]): boolean {
    const { frontmatter } = splitFrontmatter(text.replace(/^\uFEFF/, ""));
    return shouldExcludeByFrontmatter(frontmatter, rules);
}
