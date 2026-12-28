/** A line shorter than this can stand anywhere in a note ("---", "## Notes"). */
const TELLING_LINE = 20;

/**
 * Where an indexed passage stands in the note's text now, as [start, end]
 * offsets, or null. The passage can differ from the text: the note was edited
 * since it was indexed, or a content pattern took something out. Then the first
 * of its lines still in the note tells the place.
 */
export function findPassage(text: string, passage: string): [number, number] | null {
    const whole = passage.trim();
    if (!whole) return null;
    const rangeOf = (part: string): [number, number] | null => {
        const start = text.indexOf(part);
        return start < 0 ? null : [start, start + part.length];
    };
    const found = rangeOf(whole);
    if (found) return found;
    for (const line of whole.split("\n").map((l) => l.trim())) {
        const range = line.length < TELLING_LINE ? null : rangeOf(line);
        if (range) return range;
    }
    return null;
}
