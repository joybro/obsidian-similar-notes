export interface TriggerMatch {
    /** Text typed after the trigger, up to the cursor. */
    query: string;
    /** Character offset on the line where the trigger starts. */
    startCh: number;
}

/**
 * Parse the part of the editor line up to the cursor for the semantic-link
 * trigger. Returns the query (text after the last trigger occurrence) and the
 * trigger's start offset, or null when the feature is disabled / the trigger is
 * absent.
 *
 * A trigger starting with '[' is rejected so it can never re-collide with
 * Obsidian's built-in `[[` link suggester (which is index 0 and always wins).
 */
export function parseTrigger(
    lineUpToCursor: string,
    trigger: string
): TriggerMatch | null {
    if (!trigger || trigger.startsWith("[")) return null;

    // With a Japanese or Chinese input method on, the ";" key types "；". On
    // its own that is ordinary punctuation, so a one-character trigger has to
    // be typed as it is. One character for one: offsets stay the same.
    const halfWidth =
        trigger.length > 1 ? lineUpToCursor.replace(/；/g, ";") : lineUpToCursor;
    const idx = Math.max(
        lineUpToCursor.lastIndexOf(trigger),
        halfWidth.lastIndexOf(trigger)
    );
    if (idx === -1) return null;

    return {
        query: lineUpToCursor.slice(idx + trigger.length),
        startCh: idx,
    };
}

// A fence line: optional indent or blockquote markers, then 3+ backticks or
// tildes. Group 1 is the fence itself, group 2 what follows it.
const FENCE = /^[\s>]*(`{3,}|~{3,})(.*)$/;
// An opening fence may also sit on the line that starts a list item
// ("- ```js", "1. ```", "- [ ] ```"); the closing one never does.
const OPENING_FENCE =
    /^(?:[\s>]|(?:[-*+]|\d{1,9}[.)])[ \t](?:\[.\][ \t])?)*(`{3,}|~{3,})(.*)$/;

/**
 * Whether `line` sits inside a fenced code block (``` or ~~~), reading the
 * lines above it. A block left open runs to the end of the note, as it does
 * in the editor. The fence lines themselves count as inside.
 */
export function isInsideFencedCode(
    getLine: (line: number) => string,
    line: number
): boolean {
    let open: string | null = null;
    for (let i = 0; i <= line; i++) {
        const pattern: RegExp = open === null ? OPENING_FENCE : FENCE;
        const match: RegExpExecArray | null = pattern.exec(getLine(i));
        if (!match) continue;
        const fence: string = match[1];
        const rest: string = match[2];
        if (open === null) {
            // A backtick fence cannot carry a backtick in its info string:
            // that line is inline code, not a fence.
            if (fence[0] === "`" && rest.includes("`")) continue;
            open = fence;
        } else if (
            fence[0] === open[0] &&
            fence.length >= open.length &&
            rest.trim() === ""
        ) {
            if (i === line) return true;
            open = null;
        }
    }
    return open !== null;
}
