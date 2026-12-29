/**
 * Frontmatter-based file exclusion (frontmatter-exclusion spec §1).
 *
 * Rules come from settings.excludeFrontmatterRules, one per line:
 *   `key`        — exclude when the property exists and is not false/null
 *   `key: value` — exclude when the property equals the value, or the list
 *                  contains it
 *   `#tag`       — the same as `tags: tag`
 * Property names match whatever their case, as Obsidian's own do.
 *
 * Matching runs against Obsidian's parsed frontmatter
 * (metadataCache.getFileCache().frontmatter), never raw YAML text, so YAML
 * formatting variants (inline vs block lists, quoting) are irrelevant.
 */

interface FrontmatterRule {
    key: string;
    /** Undefined for bare-key rules. */
    value?: string;
}

function parseRule(line: string): FrontmatterRule | null {
    // One visible text can be stored in two Unicode forms: compare in one.
    const trimmed = line.normalize().trim();
    if (!trimmed) return null;
    // No property name starts with "#": in YAML that is a comment.
    if (trimmed.startsWith("#")) return { key: "tags", value: trimmed };

    const colonIndex = trimmed.indexOf(":");
    if (colonIndex === -1) {
        return { key: trimmed };
    }

    const key = trimmed.slice(0, colonIndex).trim();
    if (!key) return null;

    return { key, value: stripQuotes(trimmed.slice(colonIndex + 1).trim()) };
}

/** Vault frontmatter often quotes link values (`- "[[Private]]"`), and users
 * copy that form into rules — unwrap one matching pair of quotes. */
function stripQuotes(value: string): string {
    if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'")))
    ) {
        return value.slice(1, -1);
    }
    return value;
}

/** Obsidian tags are trimmed, case-insensitive and may carry a leading `#`. */
function isTagKey(key: string): boolean {
    return /^tags?$/i.test(key);
}

function normalizeTag(value: string): string {
    return value.trim().replace(/^#/, "").toLowerCase();
}

/**
 * A tag also stands for the tags nested in it, as in Obsidian's search, where
 * `tag:#private` finds `private/health`. Several tags on one line of text
 * (`tags: private, work`) are no tags to Obsidian 1.16, but whoever wrote the
 * line meant them, and missing one would send the note to a cloud provider.
 */
function tagsInclude(text: string, wanted: string): boolean {
    return tagsIn(text).some(
        (tag) => tag === wanted || tag.startsWith(`${wanted}/`)
    );
}

function tagsIn(text: string): string[] {
    return text.split(/[,\s]+/).map(normalizeTag).filter((tag) => tag !== "");
}

function valueMatches(
    fmValue: unknown,
    ruleValue: string,
    tagKey: boolean
): boolean {
    if (Array.isArray(fmValue)) {
        return fmValue.some((item) => valueMatches(item, ruleValue, tagKey));
    }
    const fmString = String(fmValue).normalize();
    // No tag holds a space or a comma: `tags: a, b` in a rule is either of them.
    if (tagKey) return tagsIn(ruleValue).some((tag) => tagsInclude(fmString, tag));
    return fmString === ruleValue;
}

/**
 * Returns true when the note's parsed frontmatter matches any exclusion rule.
 */
export function shouldExcludeByFrontmatter(
    frontmatter: Record<string, unknown> | undefined,
    rules: string[]
): boolean {
    if (!frontmatter || rules.length === 0) return false;

    for (const line of rules) {
        const rule = parseRule(line);
        if (!rule) continue;
        const key = rule.key.toLowerCase();
        const matches = Object.entries(frontmatter).some(
            ([name, value]) => isRuleKey(name.normalize().toLowerCase(), key, rule) && propertyMatches(value, rule)
        );
        if (matches) return true;
    }
    return false;
}

/** `tag: x` and `tags: x` are one rule: Obsidian's search says `tag:`, its notes say `tags:`. */
function isRuleKey(name: string, key: string, rule: FrontmatterRule): boolean {
    return name === key || (rule.value !== undefined && isTagKey(name) && isTagKey(key));
}

function propertyMatches(fmValue: unknown, rule: FrontmatterRule): boolean {
    // Bare key: present and not explicitly opted out.
    if (rule.value === undefined) return fmValue !== false && fmValue !== null;
    return valueMatches(fmValue, rule.value, isTagKey(rule.key));
}
