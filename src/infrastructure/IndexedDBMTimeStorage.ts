import log from "loglevel";
import { IdbConnection } from "./IdbConnection";
import { idbError } from "./idbError";

/**
 * MTime entry stored in IndexedDB
 */
export interface MTimeEntry {
    path: string; // Primary key
    mtime: number; // Last modified timestamp
    indexableTextHash?: string; // Hash of text used for embedding
}

/**
 * Metadata stored in IndexedDB for tracking migration status
 */
interface Metadata {
    key: string;
    value: boolean;
    timestamp: number;
}

/**
 * IndexedDB-based storage for file modification times
 * Provides persistent storage for tracking indexed notes
 */
export class IndexedDBMTimeStorage {
    private readonly mtimesStoreName = "mtimes";
    private readonly metadataStoreName = "metadata";
    private readonly connection = new IdbConnection(
        1,
        (db) => {
            if (!db.objectStoreNames.contains(this.mtimesStoreName)) {
                db.createObjectStore(this.mtimesStoreName, { keyPath: "path" });
            }
            if (!db.objectStoreNames.contains(this.metadataStoreName)) {
                db.createObjectStore(this.metadataStoreName, { keyPath: "key" });
            }
        },
        "IndexedDBMTimeStorage not initialized. Call init() first."
    );

    /**
     * Initialize the IndexedDB database
     * @param vaultId - Unique identifier for the vault (app.appId)
     */
    async init(vaultId: string): Promise<void> {
        // Use Obsidian's naming pattern: {vaultId}-{purpose}
        const dbName = `${vaultId}-similar-notes-mtimes`;
        log.info(`Initializing IndexedDB for mtimes: ${dbName}`);
        await this.connection.open(dbName);
    }

    /**
     * Get modification time for a specific path
     */
    async get(path: string): Promise<MTimeEntry | undefined> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readonly"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const request = store.get(path);

            request.onsuccess = () => {
                const entry = request.result as MTimeEntry | undefined;
                resolve(entry);
            };

            request.onerror = () => {
                log.error("Failed to get mtime:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Set modification time for a specific path
     */
    async set(
        path: string,
        mtime: number,
        indexableTextHash?: string
    ): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readwrite"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const entry: MTimeEntry = { path, mtime };
            if (indexableTextHash !== undefined) {
                entry.indexableTextHash = indexableTextHash;
            }
            const request = store.put(entry);

            transaction.oncomplete = () => resolve();

            request.onerror = () => {
                log.error("Failed to set mtime:", request.error);
                reject(idbError(request.error));
            };
            transaction.onabort = () => reject(idbError(transaction.error));
        });
    }

    /**
     * Move metadata to a new path in a single transaction
     */
    async move(
        oldPath: string,
        newPath: string,
        mtime: number,
        indexableTextHash?: string
    ): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readwrite"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const entry: MTimeEntry = { path: newPath, mtime };
            if (indexableTextHash !== undefined) {
                entry.indexableTextHash = indexableTextHash;
            }

            store.delete(oldPath);
            store.put(entry);

            transaction.oncomplete = () => resolve();
            transaction.onerror = () => {
                log.error("Failed to move note metadata:", transaction.error);
                reject(idbError(transaction.error));
            };
            transaction.onabort = () => {
                log.error("Failed to move note metadata:", transaction.error);
                reject(idbError(transaction.error));
            };
        });
    }

    /**
     * Delete modification time for a specific path
     */
    async delete(path: string): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readwrite"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const request = store.delete(path);

            transaction.oncomplete = () => resolve();

            request.onerror = () => {
                log.error("Failed to delete mtime:", request.error);
                reject(idbError(request.error));
            };
            transaction.onabort = () => reject(idbError(transaction.error));
        });
    }

    /**
     * Get all modification times as a map
     */
    async getAll(): Promise<Record<string, MTimeEntry>> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readonly"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const request = store.getAll();

            request.onsuccess = () => {
                const entries = request.result as MTimeEntry[];
                const mtimes: Record<string, MTimeEntry> = {};
                for (const entry of entries) {
                    mtimes[entry.path] = entry;
                }
                resolve(mtimes);
            };

            request.onerror = () => {
                log.error("Failed to get all mtimes:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Clear all modification times
     */
    async clear(): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.mtimesStoreName],
                "readwrite"
            );
            const store = transaction.objectStore(this.mtimesStoreName);
            const request = store.clear();

            transaction.oncomplete = () => {
                log.info("Cleared all mtimes from IndexedDB");
                resolve();
            };

            request.onerror = () => {
                log.error("Failed to clear mtimes:", request.error);
                reject(idbError(request.error));
            };
            transaction.onabort = () => reject(idbError(transaction.error));
        });
    }

    /**
     * Check if migration from JSON has been completed
     */
    async getMigrationFlag(): Promise<boolean> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.metadataStoreName],
                "readonly"
            );
            const store = transaction.objectStore(this.metadataStoreName);
            const request = store.get("migrated");

            request.onsuccess = () => {
                const metadata = request.result as Metadata | undefined;
                resolve(metadata?.value === true);
            };

            request.onerror = () => {
                log.error("Failed to get migration flag:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Set migration flag to indicate JSON migration is complete
     */
    async setMigrationFlag(value: boolean): Promise<void> {
        const db = this.connection.current ?? (await this.connection.reopen());

        return new Promise((resolve, reject) => {
            const transaction = db.transaction(
                [this.metadataStoreName],
                "readwrite"
            );
            const store = transaction.objectStore(this.metadataStoreName);
            const metadata: Metadata = {
                key: "migrated",
                value,
                timestamp: Date.now(),
            };
            const request = store.put(metadata);

            request.onsuccess = () => {
                resolve();
            };

            request.onerror = () => {
                log.error("Failed to set migration flag:", request.error);
                reject(idbError(request.error));
            };
        });
    }

    /**
     * Close the database connection
     */
    close(): void {
        this.connection.close();
        log.info("IndexedDB for mtimes closed");
    }
}
