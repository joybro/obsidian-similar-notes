import type { SettingsService } from "@/application/SettingsService";
import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { filterMarkdownFiles } from "@/utils/folderExclusion";
import { isNoteExcluded } from "@/utils/noteExclusion";
import log from "loglevel";
import { Subject, type Observable } from "rxjs";
import { TFile } from "obsidian";
import type { EventRef, MetadataCache, TAbstractFile, Vault } from "obsidian";

export type NoteChange = {
    path: string;
    // "title-backfill": the note's body chunks are indexed but it has no
    // title row yet; embed only the title (title-vector spec "Backfill").
    reason: "new" | "modified" | "deleted" | "renamed" | "title-backfill";
    mtime?: number;
    // Only set when reason === "renamed". Lets the indexing service carry
    // the existing embedding from oldPath to path without re-embedding.
    oldPath?: string;
    // How many processing attempts this change has already had. Used to cap
    // in-session retries before a note is moved to the terminal Errored state.
    attempts?: number;
    // Explicit reindex requests must bypass the unchanged-content hash check.
    forceReindex?: boolean;
};

interface FileInfo {
    path: string;
    mtime: number;
}

interface SyncAnalysis {
    toAdd: FileInfo[];      // Files that need to be added to the index
    toRemove: string[];     // Files that need to be removed from the index
    toUpdate: FileInfo[];   // Files that have changed mtime and need updating
    counts: { added: number; removed: number; updated: number };
}

/**
 * Class for managing file changes in an Obsidian vault
 */
export class NoteChangeQueue {
    /**
     * Queue of file changes to be processed
     */
    private queue: NoteChange[] = [];
    private readonly readyChanges$ = new Subject<void>();

    /**
     * Event references for cleanup
     */
    private eventRefs: EventRef[] = [];

    /**
     * Pending modification timeouts for debouncing
     */
    private pendingModifications: Map<string, number> = new Map();

    /**
     * Creates a new file change queue
     */
    constructor(
        private vault: Vault,
        private metadataCache: MetadataCache,
        private mTimeStore: IndexedNoteMTimeStore,
        private settingsService: SettingsService,
        private erroredNoteStore: ErroredNoteStore
    ) {}

    /**
     * Combined path-pattern + frontmatter-rule inclusion check. Used only for
     * bulk sync passes (initialize / apply / reindex) — live event handlers
     * keep the path-only filter, because metadataCache can lag vault events;
     * the authoritative frontmatter check runs at processing time in
     * NoteIndexingService (frontmatter-exclusion spec §2).
     */
    private isFileIncluded(file: TFile): boolean {
        const settings = this.settingsService.get();
        return !isNoteExcluded(
            file.path,
            {
                excludeFolderPatterns: settings.excludeFolderPatterns,
                excludeFrontmatterRules:
                    settings.excludeFrontmatterRules ?? [],
            },
            () => this.metadataCache.getFileCache(file)?.frontmatter
        );
    }

    /**
     * Initializes the file change queue by comparing the vault with the previous state
     * and adding changed files to the queue
     */
    async initialize(): Promise<void> {
        // Analyze what files need to be synchronized (including mtime checks)
        const analysis = this.analyzeSyncNeeds(true);
        
        // Create changes from analysis
        this.queue = [];
        this.enqueue(this.createChanges(analysis));
        
        log.info("queue size", this.queue.length);
        log.info(`Sync analysis: ${analysis.counts.added} to add, ${analysis.counts.removed} to remove, ${analysis.counts.updated} to update`);

        // Register file change event callbacks
        this.registerFileChangeCallbacks();
    }

    /**
     * Registers callbacks for file change events in the Vault
     */
    private registerFileChangeCallbacks(): void {
        // Clear any existing event refs
        this.unregisterFileChangeCallbacks();

        // Register callback for file creation
        const createRef = this.vault.on("create", async (file: TFile) => {
            if (file.extension === "md") {
                const settings = this.settingsService.get();
                // Check if file should be excluded
                const files = filterMarkdownFiles([file], settings.excludeFolderPatterns);
                if (files.length > 0) {
                    // A fresh create supersedes any prior terminal error.
                    void this.erroredNoteStore.delete(file.path);
                    // Add to queue with hash
                    this.enqueue([{
                        path: file.path,
                        reason: "new" as const,
                        mtime: file.stat.mtime,
                    }]);
                }
            }
        });
        this.eventRefs.push(createRef);

        // Register callback for file modification (with debounce)
        const modifyRef = this.vault.on("modify", async (file: TFile) => {
            if (file.extension === "md") {
                const settings = this.settingsService.get();
                // Check if file should be excluded
                const files = filterMarkdownFiles([file], settings.excludeFolderPatterns);
                if (files.length > 0) {
                    // Clear existing pending timeout for this file
                    this.cancelPendingModification(file.path);

                    // Set debounced queue addition
                    const delayMs = (settings.indexingDelaySeconds ?? 1) * 1000;
                    const timeout = window.setTimeout(() => {
                        this.pendingModifications.delete(file.path);

                        const superseded = this.takeQueuedChanges([file.path]);

                        // A fresh edit supersedes any prior terminal error.
                        void this.erroredNoteStore.delete(file.path);
                        // Add to queue
                        this.enqueue([...this.sourceDeletions(superseded, file.path), {
                            path: file.path,
                            reason: "modified" as const,
                            mtime: file.stat.mtime,
                        }]);
                    }, delayMs);

                    this.pendingModifications.set(file.path, timeout);
                }
            }
        });
        this.eventRefs.push(modifyRef);

        // Register callback for file deletion
        const deleteRef = this.vault.on("delete", (file: TFile) => {
            if (file.extension === "md") {
                this.cancelPendingModification(file.path);
                const superseded = this.takeQueuedChanges([file.path]);

                // Add to queue (no hash for deleted files)
                this.enqueue([...this.sourceDeletions(superseded, file.path), {
                    path: file.path,
                    reason: "deleted" as const,
                }]);
            }
        });
        this.eventRefs.push(deleteRef);

        // Register callback for file rename/move
        const renameRef = this.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
            if (file instanceof TFile && file.extension === "md") {
                const settings = this.settingsService.get();

                this.cancelPendingModification(oldPath);
                this.cancelPendingModification(file.path);
                const superseded = this.takeQueuedChanges([oldPath, file.path]);
                // A second rename must carry from the original indexed path,
                // not from an intermediate name that never reached the index.
                const sourcePath = superseded.find(
                    (change) => change.path === oldPath && change.reason === "renamed"
                )?.oldPath ?? oldPath;
                const cleanup = this.sourceDeletions(superseded, file.path);
                // A retry may have already moved rows to the intermediate
                // path before its title embed failed. Never strand those rows
                // when coalescing the retry with a subsequent rename.
                if (sourcePath !== oldPath && oldPath !== file.path) {
                    cleanup.push({ path: oldPath, reason: "deleted" });
                }
                // A note deleted at the destination before its deletion was
                // processed still has rows there. Taking the queued deletion
                // must not lose it, or the moved note's rows join the deleted
                // note's rows under the same path.
                if (superseded.some(
                    (change) => change.path === file.path && change.reason === "deleted"
                )) {
                    cleanup.push({ path: file.path, reason: "deleted" });
                }

                const isNewPathIncluded =
                    filterMarkdownFiles([file], settings.excludeFolderPatterns)
                        .length > 0;

                if (!isNewPathIncluded) {
                    // New location is excluded — drop the old index entry and stop.
                    this.enqueue([...cleanup, { path: oldPath, reason: "deleted" }]);
                    log.info(`File renamed/moved to excluded location: ${oldPath} -> ${file.path}`);
                    return;
                }

                // Obsidian's rename doesn't touch file content, so the mtime
                // we previously indexed should still match. If it does, the
                // embedding is still valid — carry it over to the new path
                // instead of re-embedding (issue #39, sub-issue 5).
                const indexedMtime = this.mTimeStore.getMTime(sourcePath);
                if (indexedMtime !== undefined && indexedMtime === file.stat.mtime) {
                    this.enqueue([
                        ...cleanup.filter((change) => change.path !== sourcePath),
                        {
                            path: file.path,
                            reason: "renamed",
                            oldPath: sourcePath,
                            mtime: file.stat.mtime,
                        }]);
                    log.info(`File renamed/moved (embedding preserved): ${oldPath} -> ${file.path}`);
                    return;
                }

                // Mtime changed, or the old path was never indexed — fall back
                // to full re-embed.
                this.enqueue([...cleanup, { path: oldPath, reason: "deleted" }]);
                this.enqueue([{
                    path: file.path,
                    reason: "new",
                    mtime: file.stat.mtime,
                }]);
                log.info(`File renamed/moved (content changed, re-embedding): ${oldPath} -> ${file.path}`);
            }
        });
        this.eventRefs.push(renameRef);
    }

    private cancelPendingModification(path: string): void {
        const timer = this.pendingModifications.get(path);
        if (timer !== undefined) window.clearTimeout(timer);
        this.pendingModifications.delete(path);
    }

    /** Removing a pending rename must not lose its source cleanup obligation. */
    private takeQueuedChanges(paths: string[]): NoteChange[] {
        const selected = new Set(paths);
        const removed = this.queue.filter((change) => selected.has(change.path));
        this.queue = this.queue.filter((change) => !selected.has(change.path));
        return removed;
    }

    private sourceDeletions(changes: NoteChange[], destination: string): NoteChange[] {
        const sources = new Set<string>();
        for (const change of changes) {
            if (change.reason === "renamed" && change.oldPath && change.oldPath !== destination) {
                sources.add(change.oldPath);
            }
        }
        return [...sources].map((path) => ({ path, reason: "deleted" }));
    }

    /**
     * Unregisters all file change callbacks
     */
    private unregisterFileChangeCallbacks(): void {
        // Clear all event refs
        for (const ref of this.eventRefs) {
            this.vault.offref(ref);
        }

        this.eventRefs = [];
    }

    /**
     * Cleans up the file change queue by unregistering all callbacks
     * This should be called when the queue is no longer needed
     */
    cleanup(): void {
        // Clear all pending modification timeouts
        for (const timeout of this.pendingModifications.values()) {
            window.clearTimeout(timeout);
        }
        this.pendingModifications.clear();

        this.unregisterFileChangeCallbacks();
    }

    /**
     * Adds all files to the queue regardless of whether they've changed
     */
    async enqueueAllNotes(): Promise<void> {
        // Get all files that should be indexed according to current rules
        const allFiles = this.vault.getMarkdownFiles();
        const filteredFiles = allFiles.filter((file) =>
            this.isFileIncluded(file)
        );

        // Create "modified" changes for all valid files (force reprocessing of everything)
        const newQueue: NoteChange[] = [];
        
        for (const file of filteredFiles) {
            newQueue.push({
                path: file.path,
                reason: "modified",
                mtime: file.stat.mtime,
                forceReindex: true,
            });
        }
        
        // A full reprocess supersedes all prior terminal errors.
        await this.erroredNoteStore.clear();
        this.queue = [];
        this.enqueue(newQueue);
        log.info(`Enqueued all notes: ${newQueue.length} files queued for reprocessing`);
    }

    /**
     * Re-enqueues every terminally-errored note for a fresh attempt and clears
     * the errored store. Used by the "Retry errored" UI action — for the case
     * where the file is unchanged but the underlying cause (model, connectivity,
     * settings) has been fixed.
     */
    async retryErrored(): Promise<void> {
        const paths = this.erroredNoteStore.getAllPaths();
        for (const path of paths) {
            const file = this.vault.getAbstractFileByPath(path);
            if (file instanceof TFile) {
                this.enqueue([{
                    path,
                    reason: "modified",
                    mtime: file.stat.mtime,
                    forceReindex: true,
                }]);
            }
        }
        await this.erroredNoteStore.clear();
        log.info(`Retrying ${paths.length} errored notes`);
    }

    /**
     * Polls up to maxCount items from the queue
     * Items removed from the queue are considered processed
     *
     * Note: After processing each change, you should call markFileChangeProcessed
     * to ensure the hash store is updated, preventing reprocessing if the application
     * restarts before the hash store is updated.
     */
    pollFileChanges(maxCount: number): NoteChange[] {
        // A batch may be processed in parallel, so two changes that touch the
        // same path (e.g. a queued delete and a re-create of that path, or a
        // rename source and a new note at that source) must never share one:
        // they would race on the same rows and hash. Stop the batch at the
        // first change whose paths are already taken, keeping queue order.
        const taken = new Set<string>();
        let count = 0;
        for (const change of this.queue) {
            if (count >= maxCount) break;
            const paths = change.oldPath ? [change.path, change.oldPath] : [change.path];
            if (paths.some((path) => taken.has(path))) break;
            paths.forEach((path) => taken.add(path));
            count++;
        }
        const changes = this.queue.slice(0, count);
        this.queue = this.queue.slice(count);
        return changes;
    }

    /**
     * Re-adds a change to the back of the queue for another attempt.
     * Used by the indexing service to retry a failed change in-session.
     */
    requeue(change: NoteChange): void {
        this.enqueue([change]);
    }

    /** Appends changes to the back of the queue. */
    enqueue(changes: NoteChange[]): void {
        if (changes.length === 0) return;
        this.queue.push(...changes);
        this.readyChanges$.next();
    }

    /** Ready work, after the configured edit debounce has expired. */
    getReadyChanges$(): Observable<void> {
        return this.readyChanges$.asObservable();
    }

    /**
     * Returns the number of changes remaining in the queue
     */
    getFileChangeCount(): number {
        return this.queue.length;
    }

    getNotifiableChangeCount(): number {
        return this.queue.filter((change) => change.reason !== "title-backfill").length;
    }

    /** Number of queued changes for one path (part of getFileChangeCount). */
    getQueuedCountFor(path: string): number {
        return this.queue.filter((change) => change.path === path).length;
    }

    /**
     * Returns the hash of the indexable text persisted for a note, if any.
     */
    getIndexableTextHash(path: string): string | undefined {
        return this.mTimeStore.getIndexableTextHash(path);
    }

    /**
     * Drops the persisted hash for a note (keeping its mtime). Called by the
     * indexing service right before it mutates the chunk index, so that a
     * failed write can never leave a stored hash that matches
     * previously-indexed content while the chunks themselves are gone.
     */
    async clearIndexableTextHash(path: string): Promise<void> {
        await this.mTimeStore.clearIndexableTextHash(path);
    }

    /**
     * Analyzes what files need to be synchronized between vault and index
     * 
     * @param checkMtime Whether to check modification times for existing indexed files
     * @returns Analysis of files that need to be added, removed, or updated
     */
    private analyzeSyncNeeds(checkMtime = true): SyncAnalysis {
        // Get all markdown files and apply current exclusion rules (path
        // patterns + frontmatter rules)
        const allFiles = this.vault.getMarkdownFiles();
        const filteredFiles = allFiles.filter((file) =>
            this.isFileIncluded(file)
        );

        // Create map of files that should be indexed (according to current rules)
        const shouldBeIndexed = new Map<string, number>();
        for (const file of filteredFiles) {
            shouldBeIndexed.set(file.path, file.stat.mtime);
        }
        
        // Get currently indexed files
        const currentlyIndexed = new Set(this.mTimeStore.getAllPaths());
        
        const toAdd: FileInfo[] = [];
        const toRemove: string[] = [];
        const toUpdate: FileInfo[] = [];
        
        // Find files that should be added (not currently indexed but should be)
        for (const [filePath, mtime] of shouldBeIndexed) {
            if (!currentlyIndexed.has(filePath)) {
                const errored = this.erroredNoteStore.get(filePath);
                if (errored) {
                    if (errored.mtime === mtime) {
                        // Same content that previously errored — do NOT re-queue,
                        // otherwise we re-crash on the same note every launch (#45).
                        continue;
                    }
                    // File was edited since it errored — give it a fresh attempt.
                    // delete() updates the in-memory cache + count synchronously;
                    // the IndexedDB write completes async (fine for this sync pass).
                    void this.erroredNoteStore.delete(filePath);
                }
                toAdd.push({ path: filePath, mtime });
            } else if (checkMtime) {
                // Check if existing indexed file needs update
                const storedMtime = this.mTimeStore.getMTime(filePath);
                if (storedMtime !== mtime) {
                    // An indexed note whose later edit errored keeps its old
                    // mtime and stale embedding. Same rule as above: unchanged
                    // since the error -> do not re-crash on it every launch.
                    const errored = this.erroredNoteStore.get(filePath);
                    if (errored) {
                        if (errored.mtime === mtime) {
                            continue;
                        }
                        void this.erroredNoteStore.delete(filePath);
                    }
                    toUpdate.push({ path: filePath, mtime });
                }
            }
        }
        
        // Find files that should be removed (currently indexed but should not be)
        for (const indexedPath of currentlyIndexed) {
            if (!shouldBeIndexed.has(indexedPath)) {
                toRemove.push(indexedPath);
            }
        }
        
        return {
            toAdd,
            toRemove,
            toUpdate,
            counts: {
                added: toAdd.length,
                removed: toRemove.length,
                updated: toUpdate.length
            }
        };
    }

    /**
     * Creates NoteChange objects from sync analysis
     */
    private createChanges(analysis: SyncAnalysis): NoteChange[] {
        const changes: NoteChange[] = [];
        
        // Add new files
        for (const fileInfo of analysis.toAdd) {
            changes.push({
                path: fileInfo.path,
                reason: "new",
                mtime: fileInfo.mtime
            });
        }
        
        // Update modified files
        for (const fileInfo of analysis.toUpdate) {
            changes.push({
                path: fileInfo.path,
                reason: "modified", 
                mtime: fileInfo.mtime
            });
        }
        
        // Remove deleted/excluded files
        for (const filePath of analysis.toRemove) {
            changes.push({
                path: filePath,
                reason: "deleted"
            });
        }
        
        return changes;
    }

    /**
     * Marks a file change as processed by updating the hash store
     * This should be called after processing a file change to ensure it's not reprocessed
     * if the application restarts before the hash store is updated
     */
    async markNoteChangeProcessed(
        change: NoteChange,
        indexableTextHash?: string
    ): Promise<void> {
        if (change.reason === "title-backfill") {
            // Title-only embed: the note's mtime and hash stay as they are.
            return;
        }
        if (change.reason === "deleted") {
            await this.mTimeStore.deleteMTime(change.path);
        } else if (change.reason === "renamed") {
            if (change.oldPath && change.mtime !== undefined) {
                await this.mTimeStore.moveMetadata(
                    change.oldPath,
                    change.path,
                    change.mtime,
                    indexableTextHash
                );
            } else if (change.mtime !== undefined) {
                await this.mTimeStore.setMetadata(
                    change.path,
                    change.mtime,
                    indexableTextHash
                );
            } else if (change.oldPath) {
                await this.mTimeStore.deleteMTime(change.oldPath);
            }
        } else if (change.mtime !== undefined) {
            await this.mTimeStore.setMetadata(
                change.path,
                change.mtime,
                indexableTextHash
            );
        }
    }

    /**
     * Applies current exclusion patterns by synchronizing the index with current patterns.
     * This handles both newly excluded files (removes them) and newly included files (adds them).
     * This is more efficient than a full reindex as it only processes the changed files.
     * 
     * @returns Promise that resolves to an object with counts of changes
     */
    async applyExclusionPatterns(): Promise<{ removed: number; added: number }> {
        // Analyze sync needs without checking mtime (we only care about inclusion/exclusion)
        const analysis = this.analyzeSyncNeeds(false);
        
        // Create changes from analysis
        const changes = this.createChanges(analysis);
        
        // Add all changes to queue for processing
        this.enqueue(changes);
        
        log.info(`Applied exclusion patterns: ${analysis.counts.removed} files queued for removal, ${analysis.counts.added} files queued for addition`);
        return { removed: analysis.counts.removed, added: analysis.counts.added };
    }

    /**
     * Preview how many files would be changed by applying current exclusion patterns
     * without actually queuing them for processing.
     * 
     * @returns Object with counts of files that would be removed and added
     */
    previewExclusionApplication(): { removed: number; added: number } {
        // Analyze sync needs without checking mtime (we only care about inclusion/exclusion)
        const analysis = this.analyzeSyncNeeds(false);
        
        return { removed: analysis.counts.removed, added: analysis.counts.added };
    }

}
