import { getFrontMatterInfo, parseYaml } from "obsidian";
import { shouldExcludeByFrontmatter } from "./frontmatterExclusion";

export interface SplitNoteText {
    /** The parsed properties; undefined when the note has none. */
    frontmatter: Record<string, unknown> | undefined;
    /** The text after the frontmatter, or the whole text without one. */
    body: string;
}

/**
 * A note's frontmatter read from its text. The metadata cache may have no entry
 * for the text yet, or one made from an older text. The app marks a leading "---" block as frontmatter only
 * when its YAML parses to a mapping: a block with broken YAML, a list or a
 * bare value stays in the note. getFrontMatterInfo finds the block and
 * parseYaml is the app's own parser, so the answer follows the running app. The
 * cache also skips a byte order mark before the block and counts a lone "\r"
 * (old Mac line ends) as a line end, which getFrontMatterInfo does not: it is
 * given the text without the one and with "\n" for the other, so the offsets
 * stay those of the note.
 */
export function splitFrontmatter(text: string): SplitNoteText {
    const none = { frontmatter: undefined, body: text };
    const start = text.startsWith("\uFEFF") ? 1 : 0;
    const info = getFrontMatterInfo(text.slice(start).replace(/\r(?!\n)/g, "\n"));
    if (!info.exists) return none;
    let parsed: unknown;
    try {
        parsed = parseYaml(info.frontmatter);
    } catch {
        return none;
    }
    const isMapping = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    return isMapping
        ? { frontmatter: parsed as Record<string, unknown>, body: text.slice(start + info.contentStart) }
        : none;
}

/**
 * Whether the note text itself matches an exclusion rule. The check before
 * text is embedded: the metadata cache has no entry for a note the app has not
 * parsed yet, and that reads the same as a note without properties
 * (frontmatter-exclusion spec §2).
 */
export function isTextExcluded(text: string, rules: string[]): boolean {
    const { frontmatter } = splitFrontmatter(text);
    return shouldExcludeByFrontmatter(frontmatter, rules);
}
