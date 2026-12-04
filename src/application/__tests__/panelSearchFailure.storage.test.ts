import "fake-indexeddb/auto";
import { firstValueFrom, Subject } from "rxjs";
import { expect, test, vi } from "vitest";
import type { TFile, Vault } from "obsidian";
import { Note } from "@/domain/model/Note";
import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import type { NoteChunkingService } from "@/domain/service/NoteChunkingService";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import { IndexedDBChunkStorage } from "@/infrastructure/IndexedDBChunkStorage";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";
import type { SettingsService, SimilarNotesSettings } from "../SettingsService";

test("a closed chunk store shows the search failure and reopening searches again", async () => {
    const storage = new IndexedDBChunkStorage();
    const vaultId = "panel-search-failure-storage";
    await storage.init(vaultId);
    await storage.put({
        path: "open.md", pathHash: "open", title: "open", content: "content",
        chunkIndex: 0, totalChunks: 1, embedding: [1], lastUpdated: 1,
    });
    await storage.close();
    await expect(storage.getByPath("open.md")).rejects.toThrow(
        "IndexedDB not initialized. Call init() first."
    );

    const getByPath = vi.fn(async (path: string) =>
        (await storage.getByPath(path)).map(NoteChunk.fromDTO)
    );
    const findSimilarChunks = vi.fn().mockResolvedValue([]);
    const chunks = { getByPath, findSimilarChunks } as unknown as NoteChunkRepository;
    const finder = new SimilarNoteFinder(
        chunks,
        {} as NoteChunkingService,
        {} as EmbeddingService
    );
    const file = {
        path: "open.md", basename: "open", extension: "md",
        stat: { mtime: 1, ctime: 1, size: 1 },
    } as unknown as TFile;
    const vault = { getFileByPath: vi.fn(() => file) } as unknown as Vault;
    const notes = {
        findByFile: vi.fn().mockResolvedValue(new Note("open.md", "open", "content", [])),
        getLinkedPaths: vi.fn().mockResolvedValue([]),
    } as unknown as NoteRepository;
    const settings: SimilarNotesSettings = {
        modelProvider: "builtin", modelId: "test-model", includeFrontmatter: false,
        showSourceChunk: false, showLinkButton: false, useGPU: false,
        excludeFolderPatterns: [], excludeRegexPatterns: [], regexpTestInputText: "",
        noteDisplayMode: "smart", showAtBottom: true, sidebarResultCount: 10,
        bottomResultCount: 5, minSimilarityThreshold: 0, indexingDelaySeconds: 1,
    };
    const changes = new Subject<Partial<SimilarNotesSettings>>();
    const settingsService = {
        get: () => settings,
        getNewSettingsObservable: () => changes,
    } as unknown as SettingsService;
    const coordinator = new SimilarNoteCoordinator(vault, notes, finder, settingsService);
    const view = () => firstValueFrom(coordinator.getNoteBottomViewModelObservable());

    try {
        await expect(coordinator.onFileOpen(file)).resolves.toBeUndefined();
        expect(await view()).toMatchObject({
            currentFile: file, similarNoteEntries: [], emptyReason: { kind: "search-failed" },
        });
        expect(getByPath).toHaveBeenCalledWith("open.md");

        await storage.init(vaultId);
        await expect(coordinator.onFileOpen(file)).resolves.toBeUndefined();
        expect(await view()).toMatchObject({
            currentFile: file, similarNoteEntries: [], emptyReason: { kind: "none" },
        });
        expect(getByPath).toHaveBeenCalledTimes(2);
        expect(findSimilarChunks).toHaveBeenCalledOnce();
    } finally {
        await storage.close();
    }
});
