import { limitText, type EmptyReason } from "@/components/emptyStateText";
import { MissingApiKeyError } from "@/domain/service/missingApiKey";
import { isNetworkError, loadFailureNotices, ModelLoadLimitedError, ModelNotReadyError } from "@/utils/errorHandling";
import { logRejection } from "@/utils/logRejection";
import { Subject, type Observable, type Subscription } from "rxjs";
import { serverFailureReason } from "./serverFailureReason";

/** The part of the panel coordinator the gate drives. */
export interface WaitingPanel {
    setWaiting(reason: EmptyReason | null): void;
}

/**
 * Keeps the panel from searching while the model is being downloaded or
 * loaded (panel-empty-states spec, "Model load"). A search in that window
 * throws in the provider and shows the red failure line for something that
 * clears by itself.
 */
// A model already on disk also reports progress from 0 to 100 while it is
// read (measured on desktop: about 0.6 s). Only a load still below 100 after
// this long is called a download.
export const DOWNLOAD_GRACE_MS = 2000;

/**
 * Why a model load failed, as the panel tells it: "download" for a network
 * error while fetching the built-in model, "load" for anything else.
 */
export type ModelLoadFailure = "download" | "load";

/**
 * Only the built-in model is downloaded, so only its network errors are
 * download failures; any other failure of any provider is a load failure
 * (check the model in Settings), unless the provider's server could not be
 * reached, failed by itself or met a limit (serverFailureReason).
 */
export function modelLoadFailure(error: unknown, provider: string): ModelLoadFailure {
    return provider === "builtin" && isNetworkError(error) ? "download" : "load";
}

export class ModelLoadGate {
    private loading = false;
    // Last download progress (0-100) of the current load; null until the
    // provider reports one (a model already on disk may report none).
    private percent: number | null = null;
    // True once progress has stayed below 100 for the grace period.
    private downloadShown = false;
    private graceTimer: number | null = null;
    private readonly shownProgress$ = new Subject<number>();
    // The load that failed to download, to reach its server, or because of the
    // server itself, started again when a note is opened.
    private retry: (() => Promise<void>) | null = null;
    // True while noteOpened starts that load, so begin can tell it from a
    // load the user asked for.
    private retrying = false;
    // Whether the newest load was started by noteOpened (a retry).
    private fromRetry = false;
    // The error of the newest load while its failure is held, for a search
    // that then finds no model (readyForSearch).
    private loadError: Error | null = null;
    // Whether a search starts that load again: its server was not reached or
    // failed by itself.
    private searchRetries = false;
    // Number of the newest load begun; a load replaced by a newer one (the
    // model changed meanwhile) no longer ends or fails the gate.
    private loadId = 0;
    // Resolved when the running load ends; null while no load runs.
    private loadEnded: { promise: Promise<void>; resolve: () => void } | null = null;
    // Set when the plugin unloads: no load is current any more, so a load
    // still running in the unloaded instance does not open the index or
    // restart the indexing loop (Obsidian does not wait for it).
    private closed = false;
    // Set when the newest load failed (no model loaded); cleared when the
    // next load begins.
    private lastFailed = false;
    // Set when that failure can pass without a settings change although
    // opening a note does not load again (see offersRetry).
    private mayPass = false;

    constructor(
        private readonly panel: WaitingPanel,
        private readonly graceMs = DOWNLOAD_GRACE_MS
    ) {}

    /**
     * A model load is starting (plugin start, model change, reload). Returns
     * the load's number for finish, fail and isCurrent.
     */
    begin(): number {
        // A load the user asked for always shows its failure Notice; only
        // the retries on note open share one Notice a minute.
        if (!this.retrying) {
            loadFailureNotices.reset();
        }
        this.reset();
        this.retry = null;
        this.fromRetry = this.retrying;
        this.loadError = null;
        this.searchRetries = false;
        this.lastFailed = false;
        this.mayPass = false;
        this.loading = true;
        if (!this.loadEnded) {
            let resolve: () => void = () => {};
            const promise = new Promise<void>((r) => (resolve = r));
            this.loadEnded = { promise, resolve };
        }
        this.publish();
        return ++this.loadId;
    }

    /**
     * Whether `load` is the newest load begun. null stands for work that began
     * no load (a reindex), which nothing replaces.
     */
    isCurrent(load: number | null): boolean {
        return !this.closed && (load === null || load === this.loadId);
    }

    /**
     * The plugin unloaded: every load, running or later, stops being current
     * (see isCurrent), and the download grace timer is cleared.
     */
    close(): void {
        this.closed = true;
        this.retry = null;
        this.reset();
        this.loadEnded?.resolve();
        this.loadEnded = null;
    }

    /**
     * The load `load` finished (see end); nothing if a newer load replaced it.
     * Returns whether it was still the newest load.
     */
    finish(load: number | null): boolean {
        if (load === null || !this.isCurrent(load)) {
            return false;
        }
        this.end();
        return true;
    }

    /**
     * The load finished; the panel searches again. After a failed load the
     * index is not opened, so a search would throw: the panel holds on the
     * failure line instead, for every note, until the next load begins.
     */
    end(options: { failed?: ModelLoadFailure } = {}): void {
        const failed: Record<ModelLoadFailure, EmptyReason> = {
            download: { kind: "model-download-failed" },
            load: { kind: "model-load-failed" },
        };
        this.endWith(options.failed ? failed[options.failed] : null);
    }

    // End the load and hold `held` on the panel (null: search again).
    private endWith(held: EmptyReason | null): void {
        if (!this.loading) {
            return;
        }
        this.reset();
        this.loadEnded?.resolve();
        this.loadEnded = null;
        this.shownProgress$.next(100);
        this.panel.setWaiting(held);
    }

    /**
     * The load failed: hold the failure line for its cause. After a download
     * failure, a server that could not be reached or one that failed by itself,
     * opening a note runs `retry` (the same load again), so the line's "reopen
     * the note" is true. After a rate or usage limit it does not: opening
     * notes must not spend more of it. `openaiUrl` tells OpenAI's own limit
     * from one of a server at an address the user typed.
     */
    fail(
        error: unknown,
        provider: string,
        retry: () => Promise<void>,
        load: number | null = null,
        openaiUrl?: string
    ): void {
        if (!this.isCurrent(load)) {
            return;
        }
        this.lastFailed = true;
        this.loadError = error instanceof Error ? error : new Error(String(error));
        const reason = serverFailureReason(error, { provider, openaiUrl, scope: "load" });
        const limited = reason?.kind === "limit-reached";
        this.mayPass = provider === "ollama" || limited;
        // No API key: nothing failed, the panel asks for the key. Applying
        // the key in Settings starts the next load, so there is no retry.
        if (error instanceof MissingApiKeyError) {
            this.retry = null;
            this.endWith({ kind: "needs-api-key", provider: error.provider });
            return;
        }
        if (reason) {
            this.endWith(reason);
            if (reason.kind === "limit-reached") {
                this.retry = null;
                this.loadError = new ModelLoadLimitedError(limitText(reason));
                return;
            }
            this.retry = retry;
            this.searchRetries = true;
            return;
        }
        const failure = modelLoadFailure(error, provider);
        this.end({ failed: failure });
        this.retry = null;
        if (failure === "download") {
            this.retry = retry;
            this.loadError = new ModelNotReadyError("download-failed");
        }
    }

    /**
     * Resolves when no model load is running (at once if none is). Work that
     * needs the loaded model, such as a reindex, waits on it (panel-empty-states
     * spec, "Model load").
     */
    settled(): Promise<void> {
        return this.loadEnded?.promise ?? Promise.resolve();
    }

    /**
     * Whether the newest load failed, so no model is loaded. A reindex then
     * loads the model again first instead of failing on the missing model.
     */
    needsModelLoad(): boolean {
        return this.lastFailed;
    }

    /**
     * Whether a failed load is held that opening a note would start again (a
     * server that was not reached or failed by itself, a failed built-in
     * download).
     */
    canRetry(): boolean {
        return this.retry !== null;
    }

    /**
     * Whether the status bar menu offers Retry: the loads of canRetry, a load
     * that met a rate or usage limit (429; opening notes must not spend more
     * of it), and any failed Ollama load, where the fix is on the server
     * (start it, pull the model) and not in Settings.
     */
    offersRetry(): boolean {
        return this.canRetry() || this.mayPass;
    }

    /**
     * A note was opened, or the network came back: start a load that failed
     * to download, to reach its server or because of it again (see fail).
     */
    noteOpened(): void {
        const retry = this.retry;
        this.retry = null;
        if (retry) {
            // The load begins synchronously, so the note opened next shows
            // the waiting line instead of the held failure.
            this.retrying = true;
            try {
                logRejection(retry(), "retry model load");
            } finally {
                this.retrying = false;
            }
        }
    }

    /**
     * A text search (semantic search modal, `;;` link suggest) is about to
     * run. After a load whose server was not reached or failed by itself the
     * search is the same model's problem as the panel's: it starts that load
     * again, as opening a note does, and waits for it. Any failed load that
     * is still held (also one no search starts again: a limit, a refused key)
     * throws its error, so the search Notice names the cause the panel line
     * names (for a limit, in the same words: it says how to load again). A load still running that no note open started (plugin start,
     * Apply, reindex) is not waited for, since it can be a long download: the
     * search fails at once and says so. Otherwise the search runs.
     */
    async readyForSearch(): Promise<void> {
        if (this.searchRetries) {
            this.noteOpened();
        }
        // Resolves at once when that retry has already ended.
        if (this.fromRetry) {
            await this.settled();
        }
        if (this.loadError) {
            throw this.loadError;
        }
        if (this.loading) {
            throw new ModelNotReadyError(this.downloadShown ? "downloading" : "loading");
        }
    }

    /** Make `search` ask readyForSearch before each search. */
    guarding(search: { setModelGuard(guard: () => Promise<void>): void }): this {
        search.setModelGuard(() => this.readyForSearch());
        return this;
    }

    /** Follow the download progress (the status bar's source). */
    watch(downloadProgress$: Observable<number>): Subscription {
        return downloadProgress$.subscribe((percent) => {
            if (!this.loading) {
                return;
            }
            this.percent = percent;
            if (percent < 100 && !this.downloadShown && this.graceTimer === null) {
                this.graceTimer = window.setTimeout(() => {
                    this.graceTimer = null;
                    this.downloadShown = true;
                    this.publish();
                }, this.graceMs);
            }
            this.publish();
        });
    }

    /**
     * The download percent as shown to the user: below 100 only while the
     * panel says "downloading", 100 otherwise. The status bar reads this, so
     * it shows a percent exactly when the panel does, with the same number.
     */
    getShownDownloadProgress$(): Observable<number> {
        return this.shownProgress$.asObservable();
    }

    private publish(): void {
        const reason = this.reason();
        this.shownProgress$.next(
            reason.kind === "downloading" ? reason.percent : 100
        );
        this.panel.setWaiting(reason);
    }

    private reset(): void {
        this.loading = false;
        this.percent = null;
        this.downloadShown = false;
        if (this.graceTimer !== null) {
            window.clearTimeout(this.graceTimer);
            this.graceTimer = null;
        }
    }

    // "downloading" once progress has stayed below 100 past the grace period;
    // otherwise the model is being read from disk, which takes seconds.
    private reason(): EmptyReason {
        return this.downloadShown && this.percent !== null && this.percent < 100
            ? { kind: "downloading", percent: this.percent }
            : { kind: "loading" };
    }
}
