import { matchesGlobPattern } from "./folderExclusion";
import { shouldExcludeByFrontmatter } from "./frontmatterExclusion";

/**
 * The path patterns that name nothing in the vault (frontmatter-exclusion spec
 * §4). A folder without notes counts as named: that rule works.
 *
 * @param paths every file and folder of the vault
 * @param expected patterns that may well name nothing: the ones every vault starts with
 */
export function unmatchedPathPatterns(patterns: string[], paths: string[], expected: string[]): string[] {
    return patterns.filter((pattern) =>
        !expected.includes(pattern)
        // Obsidian does not load hidden folders, so nothing in one is ever indexed.
        && !/^\/*\./.test(pattern)
        && !paths.some((path) => matchesGlobPattern(path, pattern))
    );
}

/** The frontmatter rules that no note's properties match. */
export function unmatchedFrontmatterRules(rules: string[], frontmatters: Record<string, unknown>[]): string[] {
    return rules.filter((rule) => !frontmatters.some((frontmatter) => shouldExcludeByFrontmatter(frontmatter, [rule])));
}
