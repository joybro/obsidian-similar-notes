import log from "loglevel";
import { idbError } from "./idbError";

/**
 * One IndexedDB connection that opens again after the browser closed it.
 *
 * The browser can close a connection on its own (storage trouble, an app put
 * in the background on a phone). It then fires "close", and every later
 * transaction on that connection throws. The next `reopen()` opens the same
 * database again. A connection closed on purpose, by `close()` or to give way
 * to a deleteDatabase or a version upgrade, stays closed.
 */
export class IdbConnection {
    private name = "";
    private db: IDBDatabase | null = null;
    private lost = false;
    private reopening: Promise<IDBDatabase> | null = null;

    constructor(
        private readonly version: number,
        private readonly createStores: (db: IDBDatabase) => void,
        private readonly notInitialized: string
    ) {}

    async open(name: string): Promise<void> {
        this.name = name;
        this.adopt(await this.request(true));
    }

    /** The open connection, or null when there is none (see `reopen`). */
    get current(): IDBDatabase | null {
        return this.db;
    }

    /**
     * Opens the database again after the browser closed the connection.
     * Rejects when the connection was never opened or was closed on purpose.
     */
    reopen(): Promise<IDBDatabase> {
        if (!this.lost) {
            return Promise.reject(new Error(this.notInitialized));
        }
        this.reopening ??= this.request(false)
            .then((db) => {
                if (!this.lost) {
                    // close() was called while the database was opening.
                    db.close();
                    throw new Error(this.notInitialized);
                }
                log.info(`Reopened IndexedDB: ${this.name}`);
                this.adopt(db);
                return db;
            })
            .finally(() => {
                this.reopening = null;
            });
        return this.reopening;
    }

    close(): void {
        this.db?.close();
        this.db = null;
        this.lost = false;
    }

    private adopt(db: IDBDatabase): void {
        this.db = db;
        this.lost = false;
        // Close when another connection needs the database (a deleteDatabase,
        // a version upgrade by a newer plugin instance): an instance that was
        // turned off but is still referenced would otherwise block it, and
        // every later open would queue behind it forever.
        db.onversionchange = () => {
            db.close();
            if (this.db === db) this.db = null;
        };
        db.onclose = () => {
            log.warn(`The browser closed IndexedDB: ${this.name}`);
            this.db = null;
            this.lost = true;
        };
    }

    private request(create: boolean): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.name, this.version);
            request.onerror = () => {
                log.error(`Failed to open IndexedDB ${this.name}:`, request.error);
                reject(idbError(request.error));
            };
            request.onsuccess = () => resolve(request.result);
            request.onupgradeneeded = () => {
                if (create) {
                    this.createStores(request.result);
                    return;
                }
                // The database itself is gone. A new empty one would hold only
                // the notes saved from now on while the other databases still
                // list every note as indexed, so leave it missing: the next
                // start sees no index.
                request.transaction?.abort();
            };
        });
    }
}
