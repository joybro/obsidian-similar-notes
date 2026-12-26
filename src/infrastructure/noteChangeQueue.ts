import type { SettingsService } from "@/application/SettingsService";
import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import { filterMarkdownFiles, followRename } from "@/utils/folderExclusion";
import { isNoConnectionError } from "@/utils/noConnection";
import { contentPatternsInUse, exclusionRulesOf, isNoteExcluded, type NoteExclusionSettings } from "@/utils/noteExclusion";
import log from "loglevel";
import { Subject, type Observable } from "rxjs";
import { TFile } from "obsidian";
import type { EventRef, MetadataCache, TAbstractFile, Vault } from "obsidian";
import { analyzeSyncNeeds, createSyncChanges, type SyncAnalysis } from "./noteSyncAnalysis";
import { TypedContentPatterns } from "./typedContentPatterns";
import { planRename, sourceDeletions } from "./noteRenamePlan";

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
     * Notes whose change was dropped because a rule excluded them. Settings are
     * saved at every key, so a rule being typed can match far more than it will
     * in the end (`**` matches every note, `tags` every tagged one). When a rule
     * that was never applied narrows or goes away, these notes must still reach
     * the index.
     */
    private readonly heldWhileExcluded = new Set<string>();
    /** The rules as of the last startup sync, Apply rules or Reindex. */
    private appliedRules: NoteExclusionSettings = { excludeFolderPatterns: [], excludeFrontmatterRules: [] };
    private readonly typedPatterns = new TypedContentPatterns(() => this.settingsService.get());
    /** The changes last handed out, which may still be in progress. */
    private lastPolled: NoteChange[] = [];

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
    private isFileIncluded(file: TFile, rules = this.currentRules()): boolean {
        return !isNoteExcluded(
            file.path,
            rules,
            () => this.metadataCache.getFileCache(file)?.frontmatter
        );
    }

    /** The rules as saved, which may be half typed. */
    private currentRules(): NoteExclusionSettings {
        return exclusionRulesOf(this.settingsService.get());
    }

    /** The last rules the user finished: the saved ones, or while a rule is typed those from before it. */
    private finishedRules(): NoteExclusionSettings {
        const settings = this.settingsService.get();
        return exclusionRulesOf(settings.rulesBeforeTyping ?? settings);
    }

    private isTyping(): boolean {
        return this.settingsService.get().rulesBeforeTyping !== undefined;
    }

    /** The lists of patterns that take text out of a note now, for the index and for the open note's own search. */
    contentPatterns(): string[][] {
        return contentPatternsInUse(this.settingsService.get());
    }

    /**
     * Initializes the file change queue by comparing the vault with the previous state
     * and adding changed files to the queue
     */
    async initialize(): Promise<void> {
        // Analyze what files need to be synchronized (including mtime checks).
        // While a rule is typed only the finished ones take notes out of the
        // index, and a note that the typed one excludes waits for its end.
        this.appliedRules = this.finishedRules();
        const analysis = this.analyzeSyncNeeds(true, this.appliedRules);
        const typedOut = new Set(!this.isTyping() ? [] : this.vault.getMarkdownFiles()
            .filter((file) => !this.isFileIncluded(file)).map((file) => file.path));
        const changes = createSyncChanges(analysis).filter((change) => {
            if (change.reason === "deleted" || !typedOut.has(change.path)) return true;
            this.holdExcluded(change.path);
            return false;
        });

        // Create changes from analysis
        this.queue = [];
        this.enqueue(changes);
        this.typedPatterns.apply();
        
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

        this.eventRefs.push(
            this.vault.on("create", (file: TFile) => this.onCreate(file)),
            // File modification is debounced
            this.vault.on("modify", (file: TFile) => this.onModify(file)),
            this.vault.on("delete", (file: TFile) => this.onDelete(file)),
            this.vault.on("rename", (file: TAbstractFile, oldPath: string) =>
                this.onRename(file, oldPath)
            )
        );
    }

    /** Remembers a note whose queued change was dropped by an exclusion rule. */
    holdExcluded(path: string): void {
        this.heldWhileExcluded.add(path);
    }

    /** Remembers a note whose text is being taken with contentPatterns(). */
    holdFiltered(path: string): void {
        this.typedPatterns.hold(path);
    }

    /**
     * Queues the held notes the typed rules let in. Called when the typing is
     * over: the field is left, the settings tab is closed or Apply rules is
     * pressed. A pause is not the end: at `tags: no`, on the way to
     * `tags: noindex`, it would send the very notes the rule is typed for.
     */
    settleTypedRules(): void {
        // Off (cleanup): the next startup sync finds the held notes.
        if (this.settingsService.settleRules()) this.releaseHeld();
    }

    /** Queues the held notes that the rules now let in: typing is over, or another device changed the rules. */
    releaseHeld(): void {
        if (this.eventRefs.length === 0) return;
        const release = new Set<TFile>();
        for (const path of [...this.heldWhileExcluded]) {
            const file = this.vault.getAbstractFileByPath(path);
            if (file instanceof TFile && !this.isFileIncluded(file)) continue;
            this.heldWhileExcluded.delete(path);
            // A rule that was applied is undone by Apply rules only, as the
            // settings say; a note still in the index keeps up with its text.
            if (file instanceof TFile && (this.mTimeStore.getMTime(path) !== undefined
                || this.isFileIncluded(file, this.appliedRules))) release.add(file);
        }
        // An excluded note stays held, for when that rule goes away.
        const fileAt = (path: string) => this.vault.getAbstractFileByPath(path);
        this.typedPatterns
            .release((path) => {
                const file = fileAt(path);
                return file instanceof TFile && !this.isFileIncluded(file);
            })
            .map(fileAt)
            .forEach((file) => file instanceof TFile && release.add(file));
        const released = [...release];
        const superseded = this.takeQueuedChanges(released.map((file) => file.path));
        this.enqueueFirst(released.flatMap((file) =>
            sourceDeletions(superseded.filter((change) => change.path === file.path), file.path)));
        this.enqueue(released.map((file) => ({
            path: file.path,
            reason: "modified" as const,
            mtime: file.stat.mtime,
        })));
    }

    /** Path-only exclusion check for live events (see isFileIncluded). */
    private isLiveEventIncluded(file: TFile): boolean {
        const settings = this.settingsService.get();
        return filterMarkdownFiles([file], settings.excludeFolderPatterns).length > 0;
    }

    private onCreate(file: TFile): void {
        if (file.extension !== "md") return;
        if (!this.isLiveEventIncluded(file)) {
            this.holdExcluded(file.path);
            return;
        }
        // A fresh create supersedes any prior terminal error.
        void this.erroredNoteStore.delete(file.path);
        this.enqueue([{
            path: file.path,
            reason: "new" as const,
            mtime: file.stat.mtime,
        }]);
    }

    private onModify(file: TFile): void {
        if (file.extension !== "md") return;
        if (!this.isLiveEventIncluded(file)) {
            this.holdExcluded(file.path);
            return;
        }
        // Clear existing pending timeout for this file
        this.cancelPendingModification(file.path);

        // Set debounced queue addition
        const delayMs = (this.settingsService.get().indexingDelaySeconds ?? 1) * 1000;
        const timeout = window.setTimeout(() => {
            this.pendingModifications.delete(file.path);

            const superseded = this.takeQueuedChanges([file.path]);

            // A fresh edit supersedes any prior terminal error.
            void this.erroredNoteStore.delete(file.path);
            this.enqueueFirst(sourceDeletions(superseded, file.path));
            this.enqueue([{
                path: file.path,
                reason: "modified" as const,
                mtime: file.stat.mtime,
            }]);
        }, delayMs);

        this.pendingModifications.set(file.path, timeout);
    }

    private onDelete(file: TFile): void {
        if (file.extension !== "md") return;
        this.cancelPendingModification(file.path);
        const superseded = this.takeQueuedChanges([file.path]);

        // Add to queue (no hash for deleted files)
        this.enqueueFirst(sourceDeletions(superseded, file.path));
        this.enqueue([{
            path: file.path,
            reason: "deleted" as const,
        }]);
    }

    private onRename(file: TAbstractFile, oldPath: string): void {
        // As the saved rules do (SettingsService.followRename).
        const { excludeFolderPatterns } = this.appliedRules;
        this.appliedRules = { ...this.appliedRules, excludeFolderPatterns: followRename(excludeFolderPatterns, oldPath, file.path) };
        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.cancelPendingModification(oldPath);
        this.cancelPendingModification(file.path);
        const plan = planRename({
            oldPath,
            newPath: file.path,
            mtime: file.stat.mtime,
            superseded: this.takeQueuedChanges([oldPath, file.path]),
            isNewPathIncluded: this.isLiveEventIncluded(file),
            indexedMtime: (path) => this.mTimeStore.getMTime(path),
            isQueued: (path) => this.getQueuedCountFor(path) > 0,
        });
        this.enqueueFirst(plan.first);
        plan.batches.forEach((batch) => this.enqueue(batch));
        if (plan.kind === "excluded") this.holdExcluded(file.path);
        const outcome = {
            excluded: "File renamed/moved to excluded location",
            carried: "File renamed/moved (embedding preserved)",
            "re-embed": "File renamed/moved (content changed, re-embedding)",
        }[plan.kind];
        log.info(`${outcome}: ${oldPath} -> ${file.path}`);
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
     * Adds all files to the queue regardless of whether they've changed.
     *
     * A model load can end in the middle of typing a rule. The half-typed rule
     * is not put in force then: the last applied rules also keep out what they
     * kept out, and every note left out is held for settleTypedRules.
     */
    async enqueueAllNotes(): Promise<void> {
        this.heldWhileExcluded.clear();
        this.typedPatterns.clearHeld();
        if (!this.isTyping()) {
            this.appliedRules = this.currentRules();
            this.typedPatterns.apply();
        }
        const filteredFiles = this.vault.getMarkdownFiles().filter((file) => {
            if (this.isFileIncluded(file) && this.isFileIncluded(file, this.appliedRules)) return true;
            this.holdExcluded(file.path);
            return false;
        });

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
        this.enqueueForReprocessing(paths);
        await this.erroredNoteStore.clear();
        log.info(`Retrying ${paths.length} errored notes`);
    }

    /**
     * Re-enqueues the errored notes whose model server was not reached: the
     * note was not the cause. Called when a server answered or the network
     * came back (indexing-status spec §3, "Retry triggers"). Entries leave
     * the store before the first await, so calls in a row queue a note once.
     */
    async retryUnreachable(): Promise<void> {
        const paths = Object.entries(this.erroredNoteStore.getAll())
            .filter(([, entry]) => isNoConnectionError(new Error(entry.error)))
            .map(([path]) => path);
        if (paths.length === 0) return;
        const removed = Promise.all(paths.map((path) => this.erroredNoteStore.delete(path)));
        this.enqueueForReprocessing(paths);
        await removed;
        log.info(`Retrying ${paths.length} notes that failed without a connection`);
    }

    private enqueueForReprocessing(paths: string[]): void {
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
        this.lastPolled = changes;
        return changes;
    }

    /**
     * Re-adds a change to the back of the queue for another attempt.
     * Used by the indexing service to retry a failed change in-session.
     *
     * A failed rename may have moved its rows already (only the title was left
     * to embed), and by the time of the retry a new note can have been indexed
     * under the old name. Carrying again would take that note's rows, so the
     * old path is cleared now, ahead of any new note, and the note is indexed
     * from its text.
     */
    requeue(change: NoteChange): void {
        if (change.reason !== "renamed" || !change.oldPath) {
            this.enqueue([change]);
            return;
        }
        const { oldPath, ...rest } = change;
        this.enqueueFirst([{ path: oldPath, reason: "deleted" }]);
        this.enqueue([{ ...rest, reason: "new" }]);
    }

    /** Appends changes to the back of the queue. */
    enqueue(changes: NoteChange[]): void {
        if (changes.length === 0) return;
        this.queue.push(...changes);
        this.readyChanges$.next();
    }

    /**
     * Puts deletions owed by a superseded rename ahead of the queue: a new note
     * may have taken the old name since, and must be indexed after them.
     */
    private enqueueFirst(changes: NoteChange[]): void {
        if (changes.length === 0) return;
        this.queue.unshift(...changes);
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
     * Analyzes what files need to be synchronized between vault and index,
     * using exclusion rules (path patterns + frontmatter rules), the current
     * ones by default.
     */
    private analyzeSyncNeeds(checkMtime = true, rules = this.currentRules()): SyncAnalysis {
        const includedFiles = this.vault.getMarkdownFiles().filter((file) =>
            this.isFileIncluded(file, rules)
        );
        return analyzeSyncNeeds(
            includedFiles,
            { mTimeStore: this.mTimeStore, erroredNoteStore: this.erroredNoteStore },
            checkMtime
        );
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
            // Text taken with a pattern still being typed is not final. If the
            // app closes before settleTypedRules, the unmatched mtime makes the
            // next startup sync compare the text again.
            const isProvisional = this.isTyping() && this.typedPatterns.isHeld(change.path);
            await this.mTimeStore.setMetadata(
                change.path,
                isProvisional ? 0 : change.mtime,
                indexableTextHash
            );
        }
    }

    /**
     * What Apply rules has to change. A note whose removal is still waiting or
     * in progress has its metadata, so it looks indexed: when the rules let it
     * in again it is added back, or the removal would win.
     */
    private analyzeRulesToApply(): SyncAnalysis {
        // Without checking mtime: only inclusion/exclusion matters here.
        const analysis = this.analyzeSyncNeeds(false);
        const adding = new Set(analysis.toAdd.map((file) => file.path));
        const last = new Map([...this.lastPolled, ...this.queue].map((change) => [change.path, change]));
        for (const file of this.vault.getMarkdownFiles()) {
            if (last.get(file.path)?.reason !== "deleted" || adding.has(file.path)) continue;
            if (this.isFileIncluded(file)) analysis.toAdd.push({ path: file.path, mtime: file.stat.mtime });
        }
        analysis.counts.added = analysis.toAdd.length;
        return analysis;
    }

    /**
     * Applies current exclusion patterns by synchronizing the index with current patterns.
     * This handles both newly excluded files (removes them) and newly included files (adds them).
     * This is more efficient than a full reindex as it only processes the changed files.
     * 
     * @returns Promise that resolves to an object with counts of changes
     */
    async applyExclusionPatterns(): Promise<{ removed: number; added: number }> {
        this.settleTypedRules();
        const analysis = this.analyzeRulesToApply();
        const changes = createSyncChanges(analysis);

        // Each note is queued once. A waiting rename stays, since it carries the
        // rows, and so does a forced reindex: both check the rules when their turn comes.
        const paths = new Set(changes.map((change) => change.path));
        const stays = (change: NoteChange) => change.reason === "renamed" || change.forceReindex === true;
        const staying = new Set(this.queue.filter(stays).map((change) => change.path));
        this.queue = this.queue.filter((change) => !paths.has(change.path) || stays(change));
        this.enqueue(changes.filter((change) => !staying.has(change.path)));
        this.appliedRules = this.currentRules();
        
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
        const analysis = this.analyzeRulesToApply();
        return { removed: analysis.counts.removed, added: analysis.counts.added };
    }

}
