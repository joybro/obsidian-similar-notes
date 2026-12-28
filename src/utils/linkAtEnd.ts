/**
 * Lines of a block that goes on into the next line when no blank line comes
 * between: a quote or callout, a list item, a footnote, HTML (where a link is
 * not even a link) and an indented line, which continues one of these.
 */
const TAKES_NEXT_LINE = /^(?:\s|>|[-*+](?:\s|$)|\d+[.)](?:\s|$)|\[\^[^\]]+\]:|<[a-z/!?])/i;
/** A block's name (`^name`) counts only at the end of the block. */
const BLOCK_NAME = /(?:^|\s)\^[a-z0-9-]+\s*$/i;

/**
 * What to put between a note's text and a link added at its end. The link goes
 * on the next line, and after a blank line where the last block would take it in.
 */
export function gapBeforeLinkAtEnd(text: string): string {
    const lines = text.split("\n");
    const unfinished = lines[lines.length - 1] !== "";
    if (!unfinished) lines.pop();

    // From the last line up to the blank line before it.
    const lastBlock: string[] = [];
    for (let i = lines.length - 1; i >= 0 && lines[i].trim(); i--) lastBlock.push(lines[i]);
    const takesLink =
        (lastBlock.length > 0 && BLOCK_NAME.test(lastBlock[0])) ||
        lastBlock.some((line) => TAKES_NEXT_LINE.test(line));
    return `${unfinished ? "\n" : ""}${takesLink ? "\n" : ""}`;
}
