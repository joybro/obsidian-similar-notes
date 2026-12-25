import log from "loglevel";

/**
 * Applies the user's exclude-RegExp patterns to note content, producing the
 * exact text that gets chunked, embedded, and hashed (indexable-text-hash-spec).
 * Single owner of that transformation: the indexing pipeline and the settings
 * tester preview must both go through it, so the preview always shows what will
 * really be indexed. If the transformation ever changes shape, bump
 * HASH_VERSION in indexableTextHash.ts.
 *
 * Invalid patterns are skipped individually — indexing must not drop a whole
 * note over one bad pattern. Callers can observe skips via onInvalidPattern.
 */
export function applyExclusionPatterns(
    content: string,
    patterns: string[],
    onInvalidPattern?: (pattern: string, error: unknown) => void
): string {
    let result = content;
    forEachUsable(patterns, (regex) => {
        result = result.replace(regex, "");
    }, onInvalidPattern);
    return result;
}

/**
 * The text that no list of patterns hides. Each list is applied to the full
 * content by itself: applied one after the other, the first could take out what
 * a pattern of the second needs in order to match (frontmatter-exclusion spec
 * §2). With one list this is applyExclusionPatterns.
 */
export function applyExclusionPatternLists(content: string, lists: string[][]): string {
    if (lists.length <= 1) return applyExclusionPatterns(content, lists[0] ?? []);
    const hidden = new Uint8Array(content.length);
    for (const patterns of lists) markHidden(content, patterns, hidden);
    return pick(content, offsetsOf(content).filter((at) => !hidden[at]));
}

/** Whether any list of patterns takes out a character between the two offsets. */
export function hidesAny(content: string, lists: string[][], from: number, to: number): boolean {
    const hidden = new Uint8Array(content.length);
    for (const patterns of lists) markHidden(content, patterns, hidden);
    return hidden.subarray(from, to).includes(1);
}

/** Marks the characters of the content that applyExclusionPatterns takes out. */
function markHidden(content: string, patterns: string[], hidden: Uint8Array): void {
    let text = content;
    // Where each character of the text stands in the content.
    let offsets = offsetsOf(content);
    forEachUsable(patterns, (regex) => {
        const taken = new Uint8Array(text.length);
        for (const match of text.matchAll(regex)) {
            taken.fill(1, match.index, match.index + match[0].length);
        }
        offsets.forEach((at, i) => {
            if (taken[i]) hidden[at] = 1;
        });
        offsets = offsets.filter((_, i) => !taken[i]);
        text = pick(content, offsets);
    });
}

function offsetsOf(text: string): Uint32Array {
    return new Uint32Array(text.length).map((_, i) => i);
}

/** The characters at the offsets, which ascend. Copied run by run: a note can be long. */
function pick(content: string, offsets: Uint32Array): string {
    let picked = "";
    let runStart = 0;
    for (let i = 1; i <= offsets.length; i++) {
        if (offsets[i] === offsets[i - 1] + 1) continue;
        picked += content.slice(offsets[runStart], offsets[i - 1] + 1);
        runStart = i;
    }
    return picked;
}

/** A pattern that is invalid, or too much for the engine on this text, is skipped. */
function forEachUsable(
    patterns: string[],
    apply: (regex: RegExp) => void,
    onInvalidPattern?: (pattern: string, error: unknown) => void
): void {
    for (const pattern of patterns) {
        try {
            apply(new RegExp(pattern, "gm"));
        } catch (error) {
            log.warn(`Invalid RegExp pattern: ${pattern}`, error);
            onInvalidPattern?.(pattern, error);
        }
    }
}
