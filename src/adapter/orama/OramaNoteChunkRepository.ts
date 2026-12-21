import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import { WorkerManager } from "@/infrastructure/WorkerManager";
import log from "loglevel";
import type { Vault } from "obsidian";
import type { OramaWorker } from "./OramaDatabase";
// @ts-expect-error - Worker import handled by bundler
import InlineWorkerModule from "./orama.worker";
import { logRejection } from "@/utils/logRejection";

// The bundler's inline-worker plugin turns the import into a Worker constructor;
// TypeScript only sees the worker module, so type the constructor here once.
const InlineWorker = InlineWorkerModule as unknown as new () => Worker;

export class OramaNoteChunkRepository implements NoteChunkRepository {
    private workerManager: WorkerManager<OramaWorker>;

    constructor(private readonly vault: Vault) {
        this.workerManager = new WorkerManager<OramaWorker>("OramaWorker");
    }

    async init(
        vectorSize: number,
        vaultId: string,
        loadExistingData: boolean
    ): Promise<boolean> {
        const worker = await this.workerManager.initialize(InlineWorker);

        return await this.workerManager.run(
            (current) => current.init(vectorSize, vaultId, loadExistingData),
            worker
        );
    }

    async put(noteChunk: NoteChunk): Promise<void> {
        await this.workerManager.run((worker) => worker.put(noteChunk.toDTO()));
    }

    async putMulti(chunks: NoteChunk[]): Promise<void> {
        await this.workerManager.run((worker) =>
            worker.putMulti(chunks.map((chunk) => chunk.toDTO()))
        );
    }

    async replaceByPath(path: string, chunks: NoteChunk[]): Promise<void> {
        await this.workerManager.run((worker) =>
            worker.replaceByPath(path, chunks.map((chunk) => chunk.toDTO()))
        );
    }

    async removeByPath(path: string): Promise<boolean> {
        return await this.workerManager.run((worker) => worker.removeByPath(path));
    }

    async renamePath(oldPath: string, newPath: string): Promise<boolean> {
        return await this.workerManager.run((worker) =>
            worker.renamePath(oldPath, newPath)
        );
    }

    async getByPath(path: string): Promise<NoteChunk[]> {
        const chunks = await this.workerManager.run((worker) =>
            worker.getByPath(path)
        );
        return chunks.map((chunk) => NoteChunk.fromDTO(chunk));
    }

    async findSimilarChunks(
        queryEmbedding: number[],
        limit: number,
        minScore?: number,
        excludePaths?: string[],
        options?: { bodyChunksOnly?: boolean }
    ): Promise<{ chunk: NoteChunk; score: number }[]> {
        const chunks = await this.workerManager.run((worker) =>
            worker.findSimilarChunks(
                queryEmbedding,
                limit,
                minScore,
                excludePaths,
                options
            )
        );
        return chunks.map((chunk) => ({
            ...chunk,
            chunk: NoteChunk.fromDTO(chunk.chunk),
        }));
    }

    async count(): Promise<number> {
        return await this.workerManager.run((worker) => worker.count());
    }

    async getPathsWithoutTitleChunk(): Promise<string[]> {
        return await this.workerManager.run((worker) =>
            worker.getPathsWithoutTitleChunk()
        );
    }

    public setLogLevel(level: log.LogLevelDesc): void {
        log.setLevel(level);
        log.info(
            `OramaNoteChunkRepository log level set to: ${log.getLevel()}`
        );

        logRejection(this.workerManager.updateLogLevel(level), "update worker log level");
    }

    /**
     * Dispose the repository and clean up resources
     * Should be called when the plugin is unloaded
     */
    public async dispose(): Promise<void> {
        try {
            await this.workerManager.dispose();
        } catch (error) {
            log.error("Error during OramaNoteChunkRepository disposal:", error);
        }
    }
}
