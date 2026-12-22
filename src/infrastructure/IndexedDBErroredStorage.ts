import log from "loglevel";
import { IdbConnection } from "./IdbConnection";
import { idbError } from "./idbError";

/**
 * A note that failed indexing terminally (after exhausting retries).
 */
export interface ErroredNoteEntry {
    path: string; // Primary key
    error: string; // Human-readable failure reason (last error message)
    attempts: number; // How many times processing was attempted before giving up
    mtime?: number; // File mtime at the time it errored (used to detect offline edits)
    lastTriedAt: number; // Epoch ms of the last attempt
}

/**
 * IndexedDB-based storage for terminally-errored notes.
 * Parallels IndexedDBMTimeStorage; persisted per vault so the Errored state
 * survives restarts and the same note is not blindly re-queued (and re-crashed)
 * on every launch.
 */
export class IndexedDBErroredStorage {
    private readonly storeName = "errored";
    private readonly connection = new IdbConnection(
        1,
        (db) => {
            if (!db.objectStoreNames.contains(this.storeName)) {
                db.createObjectStore(this.storeName, { keyPath: "path" });
            }
        },
        "IndexedDBErroredStorage not initialized. Call init() first."
    );

    /**
     * Initialize the IndexedDB database
     * @param vaultId - Unique identifier for the vault (app.appId)
     */
    async init(vaultId: string): Promise<void> {
        const dbName = `${vaultId}-similar-notes-errored`;
        log.info(`Initializing IndexedDB for errored notes: ${dbName}`);
        await this.connection.open(dbName);
    }

    /**
     * Insert or update an errored entry
     */
    async set(entry: ErroredNoteEntry): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());
        return new Promise((resolve, reject) => {
            const tx = db.transaction([this.storeName], "readwrite");
            const request = tx.objectStore(this.storeName).put(entry);
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(idbError(tx.error));
            request.onerror = () => {
                log.error("Failed to set errored entry:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Delete an errored entry by path
     */
    async delete(path: string): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());
        return new Promise((resolve, reject) => {
            const tx = db.transaction([this.storeName], "readwrite");
            const request = tx.objectStore(this.storeName).delete(path);
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(idbError(tx.error));
            request.onerror = () => {
                log.error("Failed to delete errored entry:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Get all errored entries as a path-keyed map
     */
    async getAll(): Promise<Record<string, ErroredNoteEntry>> {
        const db = this.connection.current ?? (await this.connection.reopen());
        return new Promise((resolve, reject) => {
            const tx = db.transaction([this.storeName], "readonly");
            const request = tx.objectStore(this.storeName).getAll();
            request.onsuccess = () => {
                const entries = request.result as ErroredNoteEntry[];
                const map: Record<string, ErroredNoteEntry> = {};
                for (const entry of entries) {
                    map[entry.path] = entry;
                }
                resolve(map);
            };
            request.onerror = () => {
                log.error("Failed to get all errored entries:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Clear all errored entries
     */
    async clear(): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());
        return new Promise((resolve, reject) => {
            const tx = db.transaction([this.storeName], "readwrite");
            const request = tx.objectStore(this.storeName).clear();
            tx.oncomplete = () => {
                log.info("Cleared all errored entries from IndexedDB");
                resolve();
            };
            tx.onabort = () => reject(idbError(tx.error));
            request.onerror = () => {
                log.error("Failed to clear errored entries:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Close the database connection
     */
    close(): void {
        this.connection.close();
        log.info("IndexedDB for errored notes closed");
    }
}
