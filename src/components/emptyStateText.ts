/**
 * Why the results list is empty, so the panel can say something true
 * (docs/panel-empty-states-spec.md). Undefined means "not computed" and
 * reads like "none".
 */
export type EmptyReason =
    | { kind: "loading" }
    | { kind: "downloading"; percent: number }
    | { kind: "no-note" }
    | { kind: "unwritten" }
    | { kind: "excluded-cloud"; provider: "OpenAI" | "Gemini" }
    | { kind: "embedding-failed" }
    | { kind: "search-failed" }
    | { kind: "model-download-failed" }
    | { kind: "model-load-failed" }
    | { kind: "needs-api-key"; provider: "OpenAI" | "Gemini" }
    | { kind: "below-threshold"; threshold: number }
    | { kind: "indexing"; remaining: number }
    | { kind: "none" };

/** Failure lines read red: a confirmed failure that won't clear by itself. */
export function isFailureReason(reason: EmptyReason | null | undefined): boolean {
    return (
        reason?.kind === "embedding-failed" ||
        reason?.kind === "search-failed" ||
        reason?.kind === "model-download-failed" ||
        reason?.kind === "model-load-failed"
    );
}

export function emptyStateText(reason: EmptyReason | undefined): string {
    switch (reason?.kind) {
        case "loading":
            return "Looking for similar notes…";
        case "downloading":
            // Same rounding as the status bar, so the two numbers agree.
            return `Downloading the model: ${Math.floor(reason.percent)}%. Similar notes will appear when it's ready.`;
        case "no-note":
            return "Open a note and similar notes will appear here.";
        case "unwritten":
            return "Write a few lines and similar notes will appear here.";
        case "excluded-cloud":
            return `This note is excluded from the index, so it isn't sent to ${reason.provider}.`;
        case "embedding-failed":
            return "Couldn't analyze this note. Check the model in Settings, then reopen the note.";
        case "search-failed":
            return "Couldn't search for similar notes. Reopen the note to try again, or restart Obsidian if it keeps happening.";
        case "model-download-failed":
            return "Couldn't download the model. Check your connection, then reopen the note.";
        case "model-load-failed":
            return "Couldn't load the model. Check the model in Settings.";
        case "needs-api-key":
            return `Add your ${reason.provider} API key in Settings to see similar notes.`;
        case "below-threshold":
            return `No notes above the minimum similarity (${reason.threshold.toFixed(2)}).`;
        case "indexing": {
            const n = reason.remaining.toLocaleString("en-US");
            const noun = reason.remaining === 1 ? "note" : "notes";
            return `Indexing your vault: ${n} ${noun} left. Results fill in as notes are indexed.`;
        }
        default:
            return "No similar notes found.";
    }
}
