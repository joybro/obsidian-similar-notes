/**
 * Rejects an operation that was still running on a resource when the resource
 * was released (closed, discarded, or replaced by a model change). The work
 * was cancelled, it did not fail, so callers may retry it without counting it.
 */
export class ResourceReleasedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ResourceReleasedError";
    }
}

/**
 * Keeps an expensive resource only while it is used, including asynchronous
 * creation. Concurrent callers share creation and hold independent leases.
 */
export class IdleResource<T> {
    private resource: T | null = null;
    private loading: Promise<T> | null = null;
    private timer: number | null = null;
    private active = 0;
    private closed = false;
    // Rejecters of operations still running on the current resource. A
    // destroyed worker never answers its pending calls, so release settles them.
    private inFlight = new Set<(error: Error) => void>();

    constructor(
        private create: () => Promise<T>,
        private destroy: (resource: T) => void,
        private idleMs: number | null
    ) {}

    get current(): T | null {
        return this.resource;
    }

    async run<R>(operation: (resource: T) => Promise<R>): Promise<R> {
        if (this.closed) throw new Error("Resource is closed");
        this.cancelTimer();
        this.active++;
        try {
            if (!this.resource && !this.loading) {
                this.loading = this.create().then((resource) => {
                    if (this.closed) {
                        this.destroy(resource);
                        throw new Error("Resource is closed");
                    }
                    this.resource = resource;
                    return resource;
                }).finally(() => {
                    this.loading = null;
                });
            }
            const resource = this.resource ?? await this.loading!;
            if (this.closed) throw new Error("Resource is closed");
            return await this.settleOnRelease(operation(resource));
        } finally {
            this.active--;
            this.scheduleRelease();
        }
    }

    /**
     * Drops the given resource now (if it is still the current one) without
     * closing: the next run creates a fresh one.
     */
    discard(resource: T): void {
        if (this.resource !== resource) return;
        this.cancelTimer();
        this.release();
    }

    close(): void {
        this.closed = true;
        this.cancelTimer();
        this.release();
    }

    private cancelTimer(): void {
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
    }

    private scheduleRelease(): void {
        if (this.closed || this.active || !this.resource || this.idleMs === null) return;
        this.timer = window.setTimeout(() => {
            this.timer = null;
            this.release();
        }, this.idleMs);
    }

    private settleOnRelease<R>(work: Promise<R>): Promise<R> {
        return new Promise<R>((resolve, reject) => {
            this.inFlight.add(reject);
            work.then(resolve, reject).finally(() => this.inFlight.delete(reject));
        });
    }

    private release(): void {
        const resource = this.resource;
        this.resource = null;
        if (resource === null) return;
        this.destroy(resource);
        const pending = [...this.inFlight];
        this.inFlight.clear();
        const error = new ResourceReleasedError(this.closed ? "Resource is closed" : "Resource was released");
        for (const reject of pending) reject(error);
    }
}
