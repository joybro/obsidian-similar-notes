import type { NoteChunkDTO } from "@/domain/model/NoteChunkDTO";
import {
    IndexedDBChunkStorage,
    type NoteChunkInternal,
} from "@/infrastructure/IndexedDBChunkStorage";
import {
    type Orama,
    type SearchParams,
    type TypedDocument,
    count,
    create,
    insertMultiple,
    remove,
    search,
} from "@orama/orama";
import log from "loglevel";

type Schema = {
    path: "string";
    pathHash: "string";
    title: "string";
    embedding: `vector[${number}]`;
    lastUpdated: "number";
    content: "string";
    chunkIndex: "number";
    totalChunks: "number";
};
type Doc = TypedDocument<Orama<Schema>>;

export class OramaWorker {
    private db: Orama<Schema> | null = null;
    private schema: Schema;
    private vectorSize: number;
    private storage: IndexedDBChunkStorage;
    // Paths that had body chunks but no title row (chunkIndex < 0) when the
    // index was loaded from IndexedDB. Snapshot for the title backfill.
    private pathsWithoutTitleChunk: string[] = [];
    // Orama ids of the title rows held in memory (see count()).
    private titleRowIds = new Set<string>();

    setLogLevel(level: log.LogLevelDesc): void {
        log.setLevel(level);
        log.info(`Worker log level set to: ${log.getLevel()}`);
    }

    async init(
        vectorSize: number,
        vaultId: string,
        loadExistingData: boolean
    ): Promise<boolean> {
        this.vectorSize = vectorSize;
        this.db = null;
        this.pathsWithoutTitleChunk = [];
        this.titleRowIds.clear();
        this.schema = {
            path: "string",
            pathHash: "string",
            title: "string",
            embedding: `vector[${this.vectorSize}]`,
            lastUpdated: "number",
            content: "string",
            chunkIndex: "number",
            totalChunks: "number",
        } as const;

        try {
            // Initialize IndexedDB storage with vault-specific ID
            this.storage = new IndexedDBChunkStorage();
            await this.storage.init(vaultId);

            if (!loadExistingData) {
                // Reindex scenario: clear IndexedDB to start fresh
                await this.storage.clear();
                log.info("Cleared IndexedDB for reindexing");
            }

            // Create empty Orama database
            const db = create({
                schema: this.schema,
            });
            this.db = db;

            if (!loadExistingData) {
                log.info("Starting with empty database for reindexing");
                return false;
            }
            return await this.loadStoredChunks(db);
        } catch (error) {
            log.error("Failed to initialize database", error);
            throw error;
        }
    }

    /**
     * Loads stored chunks into db. Returns false when they hold vectors of
     * another size (a model change whose load failed): the stored index is
     * then cleared and db starts empty, so every note must be indexed again.
     */
    private async loadStoredChunks(db: Orama<Schema>): Promise<boolean> {
        // Load data from IndexedDB in batches
        log.info("Loading chunks from IndexedDB...");
        let loadedCount = 0;
        const bodyPaths = new Set<string>();
        const titledPaths = new Set<string>();
        let staleSize = false;
        await this.storage.loadInBatches(
            100,
            async (batch) => {
                if (staleSize) return;
                // Vectors of another size come from a model change
                // whose load failed; Orama cannot hold them.
                if (batch.some((c) => c.embedding?.length !== this.vectorSize)) {
                    staleSize = true;
                    return;
                }
                for (const chunk of batch) {
                    (chunk.chunkIndex < 0 ? titledPaths : bodyPaths).add(
                        chunk.path
                    );
                }
                await this.insertRows(db, batch);
            },
            (processed, total) => {
                loadedCount = processed;
                if (processed % 500 === 0 || processed === total) {
                    log.info(
                        `Loaded ${processed}/${total} chunks from IndexedDB`
                    );
                }
            }
        );

        if (staleSize) {
            log.warn(
                `Stored vectors do not match size ${this.vectorSize}; discarding the index for a full reindex`
            );
            await this.storage.clear();
            this.db = create({ schema: this.schema });
            this.titleRowIds.clear();
            return false;
        }
        log.info(
            `Successfully loaded ${loadedCount} chunks from IndexedDB`
        );
        this.pathsWithoutTitleChunk = [...bodyPaths].filter(
            (path) => !titledPaths.has(path)
        );
        return true;
    }

    async put(noteChunk: NoteChunkDTO): Promise<void> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }

        // Validate chunk before inserting
        if (!this.isValidChunk(noteChunk)) {
            log.error(`Skipping invalid chunk: ${noteChunk.path} (chunk ${noteChunk.chunkIndex})`);
            return;
        }

        const pathHash = await this.calculatePathHash(noteChunk.path);
        const internalNoteChunk: NoteChunkInternal = {
            ...noteChunk,
            pathHash,
            lastUpdated: Date.now(),
        };

        // Insert to both Orama (in-memory) and IndexedDB (persistent)
        await this.insertRows(this.db, [internalNoteChunk]);
        await this.storage.put(internalNoteChunk);
    }

    async putMulti(chunks: NoteChunkDTO[]): Promise<void> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }

        // Reject the whole batch on any invalid chunk, before writing a row.
        // Skipping them (the old behavior) let a note whose provider returned
        // too few or wrong-sized vectors be marked processed with rows missing
        // (indexing-status spec §6: nothing downstream may swallow a failure).
        const invalid = chunks.filter((chunk) => !this.isValidChunk(chunk));
        if (invalid.length > 0) {
            // No note path in the message: describeIndexFailure matches loose
            // substrings, and a folder name must not pick the shown reason.
            throw new Error(
                `Embedding batch invalid: ${invalid.length} of ${chunks.length} chunks have no vector or a vector size other than ${this.vectorSize}`
            );
        }
        const validChunks = chunks;

        if (validChunks.length === 0) {
            log.warn("No valid chunks to insert");
            return;
        }

        const internalChunks: NoteChunkInternal[] = await Promise.all(
            validChunks.map(async (chunk) => ({
                ...chunk,
                pathHash: await this.calculatePathHash(chunk.path),
                lastUpdated: Date.now(),
            }))
        );

        // Insert to both Orama (in-memory) and IndexedDB (persistent)
        await this.insertRows(this.db, internalChunks);
        await this.storage.putMulti(internalChunks);
    }

    /**
     * Replaces all chunks of a path. The stored write is one transaction and
     * runs first, so a failure leaves both the store and memory unchanged.
     */
    async replaceByPath(path: string, chunks: NoteChunkDTO[]): Promise<void> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }
        if (chunks.some((chunk) => !this.isValidChunk(chunk))) {
            throw new Error(
                `Embedding batch invalid: a chunk has no vector or a vector size other than ${this.vectorSize}`
            );
        }
        const pathHash = await this.calculatePathHash(path);
        const internalChunks: NoteChunkInternal[] = chunks.map((chunk) => ({
            ...chunk,
            pathHash,
            lastUpdated: Date.now(),
        }));
        await this.storage.replaceByPath(path, internalChunks);
        await this.removeFromMemory(pathHash);
        await this.insertRows(this.db, internalChunks);
    }

    /**
     * Validate chunk data before inserting into database
     * Ensures embedding is a non-empty array to prevent schema validation errors
     */
    private isValidChunk(chunk: NoteChunkDTO | NoteChunkInternal): boolean {
        if (!chunk.embedding) {
            log.warn(`Chunk has no embedding: ${chunk.path} (chunk ${chunk.chunkIndex})`);
            return false;
        }
        if (!Array.isArray(chunk.embedding)) {
            log.warn(`Chunk embedding is not an array: ${chunk.path} (chunk ${chunk.chunkIndex})`);
            return false;
        }
        if (chunk.embedding.length === 0) {
            log.warn(`Chunk embedding is empty array: ${chunk.path} (chunk ${chunk.chunkIndex})`);
            return false;
        }
        if (chunk.embedding.length !== this.vectorSize) {
            log.warn(`Chunk embedding size mismatch: expected ${this.vectorSize}, got ${chunk.embedding.length} for ${chunk.path} (chunk ${chunk.chunkIndex})`);
            return false;
        }
        return true;
    }

    /**
     * Helper function to calculate a SHA-256 hash for a filepath
     */
    private async calculatePathHash(path: string): Promise<string> {
        const encoder = new TextEncoder();
        const data = encoder.encode(path);
        const hashBuffer = await crypto.subtle.digest("SHA-256", data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
    }

    async removeByPath(path: string): Promise<boolean> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }
        await this.removeFromMemory(await this.calculatePathHash(path));

        // Remove from IndexedDB
        const removedCount = await this.storage.removeByPath(path);

        return removedCount > 0;
    }

    private async insertRows(
        db: Orama<Schema>,
        rows: NoteChunkInternal[]
    ): Promise<void> {
        const ids = await insertMultiple(db, rows as Doc[]);
        rows.forEach((row, i) => {
            if (row.chunkIndex < 0) this.titleRowIds.add(ids[i]);
        });
    }

    private async removeFromMemory(pathHash: string): Promise<void> {
        if (!this.db) return;
        // Remove from Orama. A search returns at most `limit` hits, and a long
        // note can have more chunks than that: repeat until none are left.
        for (;;) {
            const results = await search(this.db, {
                term: pathHash,
                properties: ["pathHash"],
                exact: true,
                limit: 100,
            });
            if (results.hits.length === 0) break;
            let removed = 0;
            for (const hit of results.hits) {
                if (await remove(this.db, hit.id)) removed++;
                this.titleRowIds.delete(hit.id);
            }
            // Guard against a hit that cannot be removed looping forever.
            if (removed === 0) break;
        }
    }

    async renamePath(oldPath: string, newPath: string): Promise<boolean> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }

        // Pull chunks from IndexedDB — Orama's vector search results don't
        // return the full embedding, but storage has it intact.
        const existing = await this.storage.getByPath(oldPath);
        if (existing.length === 0) {
            return false;
        }

        const [oldPathHash, newPathHash] = await Promise.all([
            this.calculatePathHash(oldPath),
            this.calculatePathHash(newPath),
        ]);
        const renamed: NoteChunkInternal[] = existing.map((chunk) => {
            const { id: _id, ...rest } = chunk;
            return {
                ...rest,
                path: newPath,
                pathHash: newPathHash,
                lastUpdated: Date.now(),
            };
        });

        // Commit the move before changing search results in memory. If the
        // destination write fails, the source rows are still available for retry.
        await this.storage.replaceByPath(oldPath, renamed);
        await this.removeFromMemory(oldPathHash);
        await this.insertRows(this.db, renamed);

        return true;
    }

    async getByPath(path: string): Promise<NoteChunkDTO[]> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }

        // Get chunks directly from IndexedDB to ensure embeddings are included
        // Text-based search in Orama doesn't return vector fields
        const chunks = await this.storage.getByPath(path);

        return chunks.map((chunk) => ({
            path: chunk.path,
            title: chunk.title,
            content: chunk.content,
            chunkIndex: chunk.chunkIndex,
            totalChunks: chunk.totalChunks,
            embedding: chunk.embedding,
        }));
    }

    async findSimilarChunks(
        queryEmbedding: number[],
        limit: number,
        minScore?: number,
        excludePaths?: string[],
        options?: { bodyChunksOnly?: boolean }
    ): Promise<{ chunk: NoteChunkDTO; score: number }[]> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }

        const batchSize = limit * 2;
        let offset = 0;
        let allResults: { chunk: NoteChunkDTO; score: number }[] = [];

        // Paged search loop, exits by break (empty page or enough results)
        while (true) {
            const searchParams: SearchParams<Orama<Schema>> = {
                mode: "vector",
                vector: {
                    value: queryEmbedding,
                    property: "embedding",
                },
                similarity: minScore ?? 0,
                limit: batchSize,
                offset: offset,
            };

            const results = await search(this.db, searchParams);

            // If no more results found, break the loop
            if (results.hits.length === 0) {
                break;
            }

            // Filter results based on excludePaths
            const filteredHits = results.hits.filter((hit) => {
                if (
                    options?.bodyChunksOnly &&
                    (hit.document).chunkIndex < 0
                ) {
                    return false;
                }
                if (excludePaths) {
                    return !excludePaths.includes(hit.document.path);
                }
                return true;
            });

            // Add filtered results to our collection
            allResults = allResults.concat(
                filteredHits.map((hit) => {
                    const doc = hit.document;
                    const dto: NoteChunkDTO = {
                        path: doc.path,
                        title: doc.title,
                        content: doc.content,
                        chunkIndex: doc.chunkIndex,
                        totalChunks: doc.totalChunks,
                        embedding: doc.embedding,
                    };
                    return {
                        chunk: dto,
                        score: hit.score,
                    };
                })
            );

            // If we have enough results, break the loop
            if (allResults.length >= limit) {
                allResults = allResults.slice(0, limit);
                break;
            }

            // Increment offset for next batch
            offset += batchSize;
        }

        return allResults;
    }

    /**
     * Number of body chunks; title rows (chunkIndex < 0) are not counted.
     * They are tracked here rather than searched for: Orama's numeric index can
     * lose entries when rows are removed, so `where: { chunkIndex: { lt: 0 } }`
     * misses title rows after ordinary edits.
     */
    async count(): Promise<number> {
        if (!this.db) {
            throw new Error("Database not loaded");
        }
        return count(this.db) - this.titleRowIds.size;
    }

    getPathsWithoutTitleChunk(): string[] {
        return this.pathsWithoutTitleChunk;
    }
}
