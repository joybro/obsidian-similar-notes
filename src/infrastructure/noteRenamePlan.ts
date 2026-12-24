import type { NoteChange } from "./noteChangeQueue";

/** Removing a pending rename must not lose its source cleanup obligation. */
export const sourceDeletions = (changes: NoteChange[], destination: string): NoteChange[] => {
    const sources = new Set<string>();
    for (const change of changes) {
        if (change.reason === "renamed" && change.oldPath && change.oldPath !== destination) {
            sources.add(change.oldPath);
        }
    }
    return [...sources].map((path) => ({ path, reason: "deleted" }));
};

export interface RenameInput {
    oldPath: string;
    newPath: string;
    mtime: number;
    /** Queued changes for oldPath or newPath, taken off the queue. */
    superseded: NoteChange[];
    /** Whether the new location passes the path exclusion rules. */
    isNewPathIncluded: boolean;
    /** The mtime recorded for an indexed path, if it is indexed. */
    indexedMtime: (path: string) => number | undefined;
    /** Whether another change waits for a path, as when a new note took it. */
    isQueued: (path: string) => boolean;
}

export interface RenamePlan {
    kind: "excluded" | "carried" | "re-embed";
    /** Deletions that go ahead of everything queued. */
    first: NoteChange[];
    /** Each batch is enqueued on its own, in order. */
    batches: NoteChange[][];
}

/**
 * Deletions owed by the changes a rename supersedes, besides their rename
 * sources: an intermediate path a retry already moved rows to, and a queued
 * deletion at the destination.
 */
const renameCleanup = (
    { oldPath, newPath, superseded }: RenameInput,
    sourcePath: string
): NoteChange[] => {
    const cleanup: NoteChange[] = [];
    // A retry may have already moved rows to the intermediate
    // path before its title embed failed. Never strand those rows
    // when coalescing the retry with a subsequent rename.
    if (sourcePath !== oldPath && oldPath !== newPath) {
        cleanup.push({ path: oldPath, reason: "deleted" });
    }
    // A note deleted at the destination before its deletion was
    // processed still has rows there. Taking the queued deletion
    // must not lose it, or the moved note's rows join the deleted
    // note's rows under the same path.
    if (superseded.some(
        (change) => change.path === newPath && change.reason === "deleted"
    )) {
        cleanup.push({ path: newPath, reason: "deleted" });
    }
    return cleanup;
};

/** Decides which changes a vault rename of a markdown note queues. */
export const planRename = (input: RenameInput): RenamePlan => {
    const { oldPath, newPath, mtime, superseded } = input;
    // A second rename must carry from the original indexed path,
    // not from an intermediate name that never reached the index.
    const sourcePath = superseded.find(
        (change) => change.path === oldPath && change.reason === "renamed"
    )?.oldPath ?? oldPath;
    const cleanup = renameCleanup(input, sourcePath);
    const first = sourceDeletions(superseded, newPath);

    if (!input.isNewPathIncluded) {
        // New location is excluded — drop the old index entry and stop.
        return {
            kind: "excluded",
            first,
            batches: [[...cleanup, { path: oldPath, reason: "deleted" }]],
        };
    }

    // Obsidian's rename doesn't touch file content, so the mtime
    // we previously indexed should still match. If it does, the
    // embedding is still valid — carry it over to the new path
    // instead of re-embedding (issue #39, sub-issue 5). Not when a new note
    // waits at the original path: its rows could be the ones carried.
    const indexedMtime = input.indexedMtime(sourcePath);
    if (indexedMtime !== undefined && indexedMtime === mtime && !input.isQueued(sourcePath)) {
        return {
            kind: "carried",
            first: first.filter((change) => change.path !== sourcePath),
            batches: [[
                ...cleanup.filter((change) => change.path !== sourcePath),
                { path: newPath, reason: "renamed", oldPath: sourcePath, mtime },
            ]],
        };
    }

    // Mtime changed, or the old path was never indexed — fall back
    // to full re-embed.
    return {
        kind: "re-embed",
        first,
        batches: [
            [...cleanup, { path: oldPath, reason: "deleted" }],
            [{ path: newPath, reason: "new", mtime }],
        ],
    };
};
