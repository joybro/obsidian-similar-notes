import type { NoteChange, NoteChangeQueue } from "@/infrastructure/noteChangeQueue";
import type { Subscription } from "rxjs";
import log from "loglevel";

/**
 * How processing one change ended: "server-failed" is a rate or usage limit,
 * or the model server's own failure, which waiting may clear.
 */
export type ChangeOutcome = "done" | "failed" | "server-failed";

// The pause after a pass with a "server-failed" change, then after each
// further such pass in a row where nothing worked. A minute, because
// providers count requests per minute (indexing-status spec §3).
const SERVER_FAILURE_PAUSES = [10_000, 60_000];

/** Queue scheduling only; processing and retry policy belong to NoteIndexingService. */
export class NoteIndexingLoop {
    private timer: number | null = null;
    private subscription: Subscription | null = null;
    private generation = 0;
    private inFlightPass: Promise<unknown> | null = null;
    private paused = false;

    constructor(
        private readonly queue: NoteChangeQueue,
        private readonly process: (change: NoteChange) => Promise<ChangeOutcome>,
        private readonly supportsParallel: () => boolean,
        private readonly publishCount: (count: number) => void
    ) {}

    start(): void {
        if (this.subscription) return;
        const generation = ++this.generation;
        const current = () => generation === this.generation;
        let failedPasses = 0;
        const schedule = (delay = 1000, paused = false) => {
            if (!current()) return;
            this.paused = paused;
            this.timer = window.setTimeout(() => void run(), delay);
        };
        const run = async () => {
            if (!current()) return;
            this.timer = null;
            // A restarted loop must wait for I/O from the old generation.
            if (this.inFlightPass) {
                await this.inFlightPass;
                if (!current()) return;
            }
            try {
                this.publishCount(this.queue.getFileChangeCount());
                const changes = this.queue.pollFileChanges(this.supportsParallel() ? 5 : 1);
                if (changes.length === 0) { schedule(); return; }
                const pass = Promise.allSettled(changes.map(this.process));
                this.inFlightPass = pass;
                const outcomes = (await pass).map((result) =>
                    result.status === "fulfilled" ? result.value : "failed"
                );
                this.inFlightPass = null;
                if (outcomes.includes("done")) failedPasses = 0;
                if (outcomes.includes("server-failed")) {
                    const last = SERVER_FAILURE_PAUSES.length - 1;
                    schedule(SERVER_FAILURE_PAUSES[Math.min(failedPasses++, last)], true);
                    return;
                }
            } catch (error) {
                log.error("[NoteIndexingService] Change loop failed, retrying in 1s:", error);
                schedule();
                return;
            }
            if (current()) void run();
        };
        this.subscription = this.queue.getReadyChanges$().subscribe(() => {
            // Idle/error timers can wake early, a pause for the model server
            // cannot. An active pass drains on completion.
            // Defer so queue producers finish their mutations before polling.
            if (this.timer !== null && !this.paused) {
                window.clearTimeout(this.timer);
                schedule(0);
            }
        });
        void run();
    }

    stop(): void {
        this.generation++;
        this.subscription?.unsubscribe();
        this.subscription = null;
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
    }
}
