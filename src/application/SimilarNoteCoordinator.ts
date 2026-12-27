import type {
    EmptyReason,
    NoteBottomViewModel,
    SimilarNoteEntry,
} from "@/components/NoteBottomViewReact";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import type { TFile, Vault } from "obsidian";
import { BehaviorSubject, Subject, type Observable } from "rxjs";
import type { SettingsService } from "./SettingsService";
import log from "loglevel";
import { logRejection } from "@/utils/logRejection";
import {
    SimilarNoteCache, changesRows, changesShownLists, currentEntries, isCacheable, linkRefresh, mayEmbedOnOpen,
    onNoteMovedOrDeleted, outdatesKeptLists, panelDisplaySettings, panelEmptyReason, queryNote, rowRefresh, toSimilarNoteEntries,
    type RowRefresh, type SimilarNotesWithStatus,
} from "./similarNoteResults";

// While the panel shows "Indexing your vault", search again at most this
// often as the queue drains. Each search may embed the open note on the fly
// (it is not indexed yet), so keep it low: about 6 per minute.
export const INDEXING_RESEARCH_INTERVAL_MS = 10_000;

export class SimilarNoteCoordinator {
    private noteBottomViewModel$ = new BehaviorSubject<NoteBottomViewModel>({
        currentFile: null,
        similarNoteEntries: [],
        showLinkButton: false,
        // Before the first file-open is handled nothing has been searched.
        emptyReason: { kind: "loading" },
        noteDisplayMode: "title", // Will be properly initialized in constructor
        sidebarResultCount: 10,   // Will be properly initialized in constructor
        bottomResultCount: 5,     // Will be properly initialized in constructor
    });
    /** How to redo a list on the page after a rename, deletion or link change: panes beside the active one get no view model. */
    readonly rowChanges$ = new Subject<RowRefresh>();
    /** A setting changed what lists show: those panes ask for theirs again (listForPane). */
    readonly listsOutdated$ = new Subject<void>();
    private cache = new SimilarNoteCache(); // file path -> results
    // Counts the changes of settings a search depends on.
    private searchSettingsVersion = 0;
    // Notes still waiting to be indexed (the status bar's "N to index").
    private pendingIndexCount = 0;
    // How many of those queued changes are for a given path. The open note's
    // own queued edit never fills its own panel (it is not in its own
    // results), so only the others count toward the indexing line.
    private queuedCountFor: (path: string) => number = () => 0;
    // The content patterns to use now, which while one is being typed are not
    // just the saved ones (NoteChangeQueue.contentPatterns).
    private contentPatterns: () => string[][] = () => [
        this.settingsService.get().excludeRegexPatterns ?? [],
    ];
    // Throttle for re-searching while the panel shows the indexing line.
    private lastIndexingSearchAt = 0;
    private indexingSearchInFlight = false;
    // Set while the model is downloading or loading (ModelLoadGate): no
    // search runs and an empty panel shows this reason.
    private waitingReason: EmptyReason | null = null;
    // Path of the open note when the results it shows were found while
    // other notes were still queued. When the queue reaches zero the panel
    // searches once more (panel-empty-states spec, "Indexing").
    private partialShownFor: string | null = null;
    // The note the user opened last (null: no markdown note open;
    // undefined: nothing opened yet). A search for an unindexed note embeds
    // it on the fly and can finish after the next note's search: its result
    // is cached but never shown over the note opened after it.
    // The file, not its path: Obsidian sends no file-open when the open note
    // is renamed, it only changes file.path.
    private openedFile: TFile | null | undefined = undefined;

    constructor(
        private readonly vault: Vault,
        private readonly noteRepository: NoteRepository,
        private readonly similarNoteFinder: SimilarNoteFinder,
        private readonly settingsService: SettingsService,
        // Whether a note is excluded from the index (path patterns or
        // frontmatter rules). Defaults to "never" for callers/tests that
        // don't care about exclusion.
        private readonly isExcluded: (path: string) => boolean = () => false,
        // A result row's text (title-property spec §3); default: file name.
        private readonly titleOf: (file: TFile, fallback: string) => string = (_f, t) => t
    ) {
        this.publishDisplaySettings();

        this.settingsService.getNewSettingsObservable().subscribe((changed) => {
            if (outdatesKeptLists(changed)) {
                this.cache.clear();
                this.searchSettingsVersion++;
            }
            if (!changesShownLists(changed)) return;
            this.publishDisplaySettings();
            const file = this.noteBottomViewModel$.value.currentFile;
            if (file && changesRows(changed)) {
                logRejection(this.emitNoteBottomViewModel(file), "refresh similar notes");
            }
            this.listsOutdated$.next();
        });
    }

    // The display settings every view model carries.
    private displaySettings() {
        return panelDisplaySettings(this.settingsService.get());
    }

    private publishDisplaySettings() {
        const view = this.noteBottomViewModel$.value;
        this.noteBottomViewModel$.next({ ...view, ...this.displaySettings() });
    }

    /**
     * Follow the live count of notes waiting to be indexed (the status bar's
     * "N to index"), so an empty panel during indexing can say so instead of
     * "No similar notes found." Wired after the indexing service exists.
     *
     * While the panel shows the indexing line it searches again as the count
     * drops (throttled, INDEXING_RESEARCH_INTERVAL_MS), so results fill in as
     * notes are indexed, as the line promises, and once more when
     * the queue reaches zero. A plain "none" panel switches to the indexing
     * line when notes become queued (the open note may have been
     * searched before the first count was published).
     */
    watchPendingIndexCount(
        pendingIndexCount$: Observable<number>,
        queuedCountFor?: (path: string) => number,
        contentPatterns?: () => string[][]
    ) {
        if (contentPatterns) this.contentPatterns = contentPatterns;
        if (queuedCountFor) {
            this.queuedCountFor = queuedCountFor;
        }
        return pendingIndexCount$.subscribe((count) => {
            this.pendingIndexCount = count;
            this.cache.dropCompletedPartial((p) => this.pendingOtherThan(p));
            const view = this.noteBottomViewModel$.value;
            const reason = view.emptyReason?.kind;
            if (!view.currentFile) {
                return;
            }
            // The panel's reason was computed when others were last 0
            // ("none") or positive ("indexing"), so it carries the previous
            // state.
            const others = this.pendingOtherThan(view.currentFile.path);
            if (others === 0 && this.partialShownFor === view.currentFile.path) {
                // Results already show, but they were found on an
                // incomplete index: look once more now that it is complete.
                this.partialShownFor = null;
                void this.emitNoteBottomViewModel(view.currentFile, {
                    onlyIfStillCurrent: true,
                });
                return;
            }
            if (reason === "none" && others > 0) {
                // The empty result was cached as final; drop it so the
                // searches below actually look again.
                this.cache.delete(view.currentFile.path);
                this.noteBottomViewModel$.next({
                    ...view,
                    emptyReason: { kind: "indexing", remaining: count },
                });
                return;
            }
            if (reason !== "indexing") {
                return;
            }
            if (others > 0) {
                this.noteBottomViewModel$.next({
                    ...view,
                    emptyReason: { kind: "indexing", remaining: count },
                });
                if (
                    Date.now() - this.lastIndexingSearchAt >=
                    INDEXING_RESEARCH_INTERVAL_MS
                ) {
                    void this.researchWhileIndexing(view.currentFile);
                }
            } else {
                // Indexing of the other notes finished while this note showed
                // the indexing line (the open note itself may still be
                // queued): search again now that the index is complete.
                void this.emitNoteBottomViewModel(view.currentFile);
            }
        });
    }

    /**
     * Follow renames and deletions of the notes in the panel (title-property
     * spec §5) and the links of the note it is for (obsidian-host-integration
     * spec §6). Returns the function that stops listening.
     */
    watchVault(): () => void {
        const redo = (refresh: RowRefresh) => {
            this.updateShownRows(refresh);
            this.rowChanges$.next(refresh);
        };
        const stopFiles = onNoteMovedOrDeleted(this.vault, (path, oldPath, deleted) => {
            this.cache.delete(oldPath);
            redo(rowRefresh(path, deleted || this.isExcluded(path), this.titleOf));
        });
        const stopLinks = this.noteRepository.onLinksResolved((path, linkedPaths) => {
            const refresh = linkRefresh(path, linkedPaths);
            const cached = this.cache.get(path);
            if (cached) cached.notes = refresh(cached.notes, path);
            redo(refresh);
        });
        return () => { stopFiles(); stopLinks(); };
    }

    // The shown list after a note in it was renamed or deleted, or its own links changed.
    private updateShownRows(refresh: RowRefresh) {
        const view = this.noteBottomViewModel$.value;
        const shown = view.similarNoteEntries;
        const rows = refresh(shown, view.currentFile?.path);
        if (!view.currentFile || rows === shown) return;
        if (rows.length < shown.length) {
            // The next best note takes the free place: search again once the
            // index has caught up. Many deletions share that one search.
            this.cache.delete(view.currentFile.path);
            this.partialShownFor = view.currentFile.path;
        }
        this.noteBottomViewModel$.next({
            ...view,
            similarNoteEntries: rows,
            emptyReason: rows.length > 0 ? undefined : { kind: "none" },
        });
    }

    /**
     * The index changed: lists found before it are not served again, so a
     * note the user comes back to is searched on the index as it is now. The
     * list on the page stays; the indexing service refreshes the open note's.
     */
    dropCachedLists() {
        this.cache.clear();
    }

    private pendingOtherThan(path: string): number {
        return Math.max(0, this.pendingIndexCount - this.queuedCountFor(path));
    }

    // One throttled search while the indexing line shows; skipped while a
    // previous one is still running or the user has moved to another note.
    private async researchWhileIndexing(file: TFile) {
        if (this.indexingSearchInFlight) {
            return;
        }
        this.indexingSearchInFlight = true;
        try {
            await this.emitNoteBottomViewModel(file, {
                onlyIfStillCurrent: true,
            });
        } finally {
            this.indexingSearchInFlight = false;
        }
    }

    getNoteBottomViewModelObservable() {
        return this.noteBottomViewModel$.asObservable();
    }

    async onFileOpen(file: TFile | null) {
        if (!file || file.extension !== "md") {
            this.openedFile = null;
            // No active markdown file — clear the sidebar so it doesn't keep
            // showing similar notes for a file the user has navigated away from.
            // No search ran, so "No similar notes found." would not be true.
            this.noteBottomViewModel$.next(this.emptyView(null, { kind: "no-note" }));
            return;
        }

        this.openedFile = file;
        await this.emitNoteBottomViewModel(file);
    }

    /** Null when that was no note, undefined before the first file-open is handled. */
    readonly openedLast = (): TFile | null | undefined => this.openedFile;

    private emptyView(file: TFile | null, emptyReason: EmptyReason): NoteBottomViewModel {
        return {
            currentFile: file,
            similarNoteEntries: [],
            emptyReason,
            ...this.displaySettings(),
        };
    }

    /**
     * Called by ModelLoadGate. A reason holds searches and shows on an empty
     * waiting panel; null releases them and searches for the note opened
     * meanwhile. After a failed load the reason is the failure line: no
     * search runs, since the index was not opened and a search would throw.
     */
    setWaiting(reason: EmptyReason | null) {
        const held = this.waitingReason?.kind;
        const wasWaiting = this.waitingReason !== null;
        this.waitingReason = reason;
        const view = this.noteBottomViewModel$.value;
        const kind = view.emptyReason?.kind;
        // Only a line the gate put there is replaced; a search result stays.
        const gateFailure = kind !== undefined && kind === held;
        if (kind !== "loading" && kind !== "downloading" && !gateFailure) {
            return;
        }
        if (reason) {
            this.noteBottomViewModel$.next({ ...view, emptyReason: reason });
        } else if (wasWaiting && view.currentFile) {
            logRejection(this.emitNoteBottomViewModel(view.currentFile), "search after model load");
        }
    }

    async emitNoteBottomViewModelFromPath(path: string) {
        const file = this.vault.getFileByPath(path);
        if (!file) {
            return;
        }

        await this.emitNoteBottomViewModel(file);
    }

    /**
     * Refresh metadata derived from the active note without repeating vector
     * search. Used when indexing proves the effective embedding text is
     * unchanged but excluded content may have changed links.
     *
     * @param verifiedMtime The stat mtime of the change whose content was
     * hash-verified as unchanged. The cache is stamped with THIS mtime, never
     * the live stat: a real edit landing between the hash check and this
     * refresh would otherwise mark the pre-edit results fresh for the new
     * mtime, and getSimilarNotes would keep serving them after re-embedding.
     */
    async refreshCachedNoteMetadataFromPath(
        path: string,
        verifiedMtime?: number
    ): Promise<boolean> {
        const file = this.vault.getFileByPath(path);
        if (!file) {
            return false;
        }

        const settings = this.settingsService.get();
        const cacheKey = file.path;
        const currentView = this.noteBottomViewModel$.value;
        if (
            !this.cache.has(cacheKey) &&
            currentView.currentFile?.path !== file.path
        ) {
            return false;
        }

        // Only the resolved links are needed — no file content read.
        const relink = linkRefresh(file.path, await this.noteRepository.getLinkedPaths(file.path));
        const updateLinks = (entries: SimilarNoteEntry[]) => relink(entries, file.path);

        const cached = this.cache.get(cacheKey);
        if (cached) {
            const updatedNotes = updateLinks(cached.notes);
            this.cache.set(cacheKey, { ...cached, mtime: verifiedMtime ?? cached.mtime, notes: updatedNotes });

            const latestView = this.noteBottomViewModel$.value;
            if (latestView.currentFile?.path === file.path) {
                const threshold = settings.minSimilarityThreshold;
                this.noteBottomViewModel$.next({
                    ...latestView,
                    similarNoteEntries: this.withoutExcludedTargets(
                        updatedNotes
                    ).filter((entry) => entry.similarity >= threshold),
                });
            }
            return true;
        }

        const latestView = this.noteBottomViewModel$.value;
        if (latestView.currentFile?.path !== file.path) {
            return false;
        }
        this.noteBottomViewModel$.next({
            ...latestView,
            similarNoteEntries: this.withoutExcludedTargets(
                updateLinks(latestView.similarNoteEntries)
            ),
        });
        return true;
    }

    async emitNoteBottomViewModel(
        file: TFile,
        options: { onlyIfStillCurrent?: boolean } = {}
    ) {
        // Any search restarts the indexing re-search throttle: the panel
        // just looked, so the next look waits a full interval.
        this.lastIndexingSearchAt = Date.now();
        if (this.waitingReason) {
            this.partialShownFor = null;
            this.noteBottomViewModel$.next(this.emptyView(file, this.waitingReason));
            return;
        }
        let result: SimilarNotesWithStatus;
        try {
            result = await this.getSimilarNotesWithStatus(file);
        } catch (error) {
            log.error("Failed to search similar notes:", file.path, error);
            this.cache.delete(file.path);
            if (this.isStale(file, options.onlyIfStillCurrent)) {
                return;
            }
            this.partialShownFor = null;
            this.noteBottomViewModel$.next(
                this.emptyView(file, { kind: "search-failed" })
            );
            return;
        }
        if (this.isStale(file, options.onlyIfStillCurrent)) {
            return;
        }
        this.partialShownFor = result.partial ? file.path : null;
        this.noteBottomViewModel$.next(this.viewOf(file, result));
        if (this.partialShownFor === file.path && this.pendingOtherThan(file.path) === 0) {
            // The queue emptied while this search ran: no count change is
            // left to trigger the last search, so run it now.
            this.partialShownFor = null;
            this.cache.delete(file.path);
            await this.emitNoteBottomViewModel(file, {
                onlyIfStillCurrent: true,
            });
        }
    }

    private viewOf(file: TFile, { notes, status, error }: SimilarNotesWithStatus): NoteBottomViewModel {
        const settings = this.settingsService.get();
        const threshold = settings.minSimilarityThreshold;
        const filtered = notes.filter((entry) => entry.similarity >= threshold);
        return {
            currentFile: file,
            similarNoteEntries: filtered,
            emptyReason:
                filtered.length > 0
                    ? undefined
                    : panelEmptyReason({
                        status, error, rawCount: notes.length, threshold,
                        provider: settings.modelProvider,
                        openaiUrl: settings.openaiUrl,
                        pendingOthers: this.pendingOtherThan(file.path),
                        pendingTotal: this.pendingIndexCount,
                    }),
            ...this.displaySettings(),
        };
    }

    /**
     * The list of a pane beside the active one, redone with the settings as
     * they are now. Null leaves the pane as it is: the active note's list
     * comes with the view model, and a failed search has nothing better.
     */
    async listForPane(file: TFile): Promise<NoteBottomViewModel | null> {
        if (this.waitingReason || this.noteBottomViewModel$.value.currentFile === file) return null;
        const result = await this.getSimilarNotesWithStatus(file);
        return result.status === "embedding-failed" ? null : this.viewOf(file, result);
    }

    // A finished search is not posted for a note the user has left since
    // (a slow on-the-fly search can end after the next note's), nor, for a
    // current-note-only re-search, for a note no longer shown.
    private isStale(file: TFile, onlyIfStillCurrent?: boolean): boolean {
        const movedOn = this.openedFile !== undefined && this.openedFile?.path !== file.path;
        const notShown = this.noteBottomViewModel$.value.currentFile?.path !== file.path;
        return movedOn || (!!onlyIfStillCurrent && notShown);
    }

    /**
     * Results for one note outside the panel (the export command). Rejects
     * when the note could not be embedded: no search ran, so an empty list
     * would wrongly read as "no similar notes".
     */
    async getSimilarNotes(file: TFile): Promise<SimilarNoteEntry[]> {
        const { notes, status } = await this.getSimilarNotesWithStatus(file);
        if (status === "embedding-failed") {
            throw new Error(`Failed to embed ${file.path}`);
        }
        return notes;
    }

    private async getSimilarNotesWithStatus(file: TFile): Promise<SimilarNotesWithStatus> {
        const settings = this.settingsService.get();
        const settingsVersion = this.searchSettingsVersion;
        const allowAdHocEmbedding = await mayEmbedOnOpen(
            file, settings, this.isExcluded, this.noteRepository
        );

        // The cache is keyed on the source's mtime only, so an exclusion
        // applied after caching (path pattern saved, frontmatter rule matched
        // on another note) does not invalidate it. Re-check exclusion on every
        // read instead (frontmatter-exclusion spec §2.1).
        // Titles are resolved again for the same reason, and a list that lost
        // a row to a deletion is searched again to fill its place.
        const cacheEntry = this.cache.get(file.path);
        const cachedRows = currentEntries(this.vault, cacheEntry?.notes ?? [], this.titleOf);
        if (
            cacheEntry &&
            cacheEntry.mtime === file.stat.mtime &&
            cachedRows.length === cacheEntry.notes.length &&
            allowAdHocEmbedding
        ) {
            return {
                notes: this.withoutExcludedTargets(cachedRows),
                status: cacheEntry.status,
                partial: cacheEntry.partial,
            };
        }

        const rawNote = await this.noteRepository.findByFile(
            file,
            !settings.includeFrontmatter
        );
        const note = queryNote(rawNote, this.contentPatterns());
        const maxResultCount = Math.max(settings.sidebarResultCount, settings.bottomResultCount);
        // Judged before the search: a queue that empties while it runs
        // still leaves a list found on the incomplete index.
        const partial = this.pendingOtherThan(file.path) > 0;
        const { notes: similarNotes, status, error } =
            await this.similarNoteFinder.findSimilarNotesWithStatus(
                note,
                maxResultCount,
                { allowAdHocEmbedding }
            );

        // "14" typed as a result count is saved as 1 and then as 14: the list
        // found for the 1 must be neither shown nor kept.
        if (settingsVersion !== this.searchSettingsVersion) return this.getSimilarNotesWithStatus(file);

        const similarNoteEntries = toSimilarNoteEntries(
            this.vault,
            similarNotes,
            settings.showSourceChunk,
            this.titleOf
        );

        if (isCacheable(status, similarNoteEntries.length, this.pendingOtherThan(file.path))) {
            this.cache.set(file.path, {
                mtime: file.stat.mtime,
                notes: similarNoteEntries,
                status,
                partial,
            });
        }

        return {
            notes: this.withoutExcludedTargets(similarNoteEntries),
            status,
            error,
            partial,
        };
    }

    // A target excluded after its chunks were indexed can still come back
    // from the finder until the index removal lands, and from the cache
    // afterwards. Filter both so excluded notes never appear as results.
    private withoutExcludedTargets(entries: SimilarNoteEntry[]): SimilarNoteEntry[] {
        return entries.filter((entry) => !this.isExcluded(entry.file.path));
    }
}
