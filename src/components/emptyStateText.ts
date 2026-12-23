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
    | { kind: "model-unreachable"; check: "internet" | "server" | "ollama" }
    | { kind: "model-server-failed"; cause: "error" | "timeout" }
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
        reason?.kind === "model-load-failed" ||
        reason?.kind === "model-unreachable" ||
        reason?.kind === "model-server-failed"
    );
}

/**
 * Whether the line's way forward is in Settings, so it gets the
 * `Open settings` button (panel-empty-states spec). An unreachable server
 * gets it only when Settings holds something to fix: the server address
 * (Ollama, an OpenAI-compatible server). With a fixed host (OpenAI, Gemini)
 * the cause is the internet connection and Settings has nothing to change,
 * nor does it for a server that failed by itself (model-server-failed).
 */
export function offersOpenSettings(reason: EmptyReason | null | undefined): boolean {
    return (
        reason?.kind === "needs-api-key" ||
        reason?.kind === "model-load-failed" ||
        reason?.kind === "embedding-failed" ||
        (reason?.kind === "model-unreachable" && reason.check !== "internet")
    );
}

// What to check for each cause of an unreachable model server. The same
// causes as the load's Notice (describeIndexFailure), so the Notice and the
// line that stays after it never name different ones.
const UNREACHABLE_CHECK = {
    internet: "Check your internet connection",
    server: "Check the server URL and that the server is running",
    ollama: "If you use Ollama, check that it's running",
} as const;

// The same causes as temporaryServerFailure's Notice sentences.
const SERVER_FAILED = {
    error: "The model server had an error",
    timeout: "The model server didn't answer in time",
} as const;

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
        case "model-unreachable":
            return `Couldn't reach the model server. ${UNREACHABLE_CHECK[reason.check]}, then reopen the note.`;
        case "model-server-failed":
            return `${SERVER_FAILED[reason.cause]}. Wait a moment, then reopen the note.`;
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
