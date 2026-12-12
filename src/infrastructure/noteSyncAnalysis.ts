import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import type { TFile } from "obsidian";
import type { NoteChange } from "./noteChangeQueue";

interface FileInfo {
    path: string;
    mtime: number;
}

export interface SyncAnalysis {
    toAdd: FileInfo[];      // Files that need to be added to the index
    toRemove: string[];     // Files that need to be removed from the index
    toUpdate: FileInfo[];   // Files that have changed mtime and need updating
    counts: { added: number; removed: number; updated: number };
}

export interface SyncStores {
    mTimeStore: IndexedNoteMTimeStore;
    erroredNoteStore: ErroredNoteStore;
}

/**
 * True when a note errored on exactly this content, so it must not be
 * queued again (otherwise we re-crash on the same note every launch, #45).
 * A note edited since its error gets a fresh attempt: its errored entry is
 * dropped. delete() updates the in-memory cache + count synchronously; the
 * IndexedDB write completes async (fine for this sync pass).
 */
const skipUnchangedErrored = (
    erroredNoteStore: ErroredNoteStore,
    path: string,
    mtime: number
): boolean => {
    const errored = erroredNoteStore.get(path);
    if (!errored) return false;
    if (errored.mtime === mtime) return true;
    void erroredNoteStore.delete(path);
    return false;
};

/**
 * Analyzes what files need to be synchronized between vault and index.
 *
 * @param includedFiles Markdown files that pass the current exclusion rules
 * @param checkMtime Whether to check modification times for existing indexed files
 */
export const analyzeSyncNeeds = (
    includedFiles: TFile[],
    { mTimeStore, erroredNoteStore }: SyncStores,
    checkMtime = true
): SyncAnalysis => {
    // Create map of files that should be indexed (according to current rules)
    const shouldBeIndexed = new Map<string, number>();
    for (const file of includedFiles) {
        shouldBeIndexed.set(file.path, file.stat.mtime);
    }

    // Get currently indexed files
    const currentlyIndexed = new Set(mTimeStore.getAllPaths());

    const toAdd: FileInfo[] = [];
    const toUpdate: FileInfo[] = [];

    for (const [filePath, mtime] of shouldBeIndexed) {
        if (!currentlyIndexed.has(filePath)) {
            // Not currently indexed but should be
            if (skipUnchangedErrored(erroredNoteStore, filePath, mtime)) continue;
            toAdd.push({ path: filePath, mtime });
        } else if (checkMtime && mTimeStore.getMTime(filePath) !== mtime) {
            // An indexed note whose later edit errored keeps its old
            // mtime and stale embedding. Same rule as above: unchanged
            // since the error -> do not re-crash on it every launch.
            if (skipUnchangedErrored(erroredNoteStore, filePath, mtime)) continue;
            toUpdate.push({ path: filePath, mtime });
        }
    }

    // Files that should be removed (currently indexed but should not be)
    const toRemove = [...currentlyIndexed].filter(
        (indexedPath) => !shouldBeIndexed.has(indexedPath)
    );

    return {
        toAdd,
        toRemove,
        toUpdate,
        counts: {
            added: toAdd.length,
            removed: toRemove.length,
            updated: toUpdate.length,
        },
    };
};

/** Creates NoteChange objects from a sync analysis: adds, updates, removals. */
export const createSyncChanges = (analysis: SyncAnalysis): NoteChange[] => [
    ...analysis.toAdd.map((fileInfo): NoteChange => ({
        path: fileInfo.path,
        reason: "new",
        mtime: fileInfo.mtime,
    })),
    ...analysis.toUpdate.map((fileInfo): NoteChange => ({
        path: fileInfo.path,
        reason: "modified",
        mtime: fileInfo.mtime,
    })),
    ...analysis.toRemove.map((filePath): NoteChange => ({
        path: filePath,
        reason: "deleted",
    })),
];
