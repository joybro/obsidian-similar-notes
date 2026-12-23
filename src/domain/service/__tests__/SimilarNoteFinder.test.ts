import { describe, expect, it, vi } from "vitest";
import { Note } from "@/domain/model/Note";
import { NoteChunk } from "@/domain/model/NoteChunk";
import type { NoteChunkRepository } from "@/domain/repository/NoteChunkRepository";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import type { NoteChunkingService } from "@/domain/service/NoteChunkingService";
import { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";

function chunk(path: string, content: string): NoteChunk {
    return new NoteChunk(path, path.replace(/\.md$/, ""), content, 0, 1, [1, 0, 0]);
}

describe("SimilarNoteFinder linked-note handling (show-linked-notes-marked spec)", () => {
    it("includes linked notes, flags isLinked, and only excludes the note itself", async () => {
        const activeChunk = chunk("Active.md", "active body");
        let capturedExclude: string[] | undefined;

        const repo: Partial<NoteChunkRepository> = {
            getByPath: vi.fn(async () => [activeChunk]),
            findSimilarChunks: vi.fn(async (_emb, _limit, _min, exclude) => {
                capturedExclude = exclude;
                return [
                    { chunk: chunk("Linked.md", "linked body"), score: 0.9 },
                    { chunk: chunk("Unlinked.md", "unlinked body"), score: 0.7 },
                ];
            }),
        };
        const chunking: Partial<NoteChunkingService> = { split: vi.fn() };
        const embedding: Partial<EmbeddingService> = { embedText: vi.fn() };

        const finder = new SimilarNoteFinder(
            repo as NoteChunkRepository,
            chunking as NoteChunkingService,
            embedding as EmbeddingService
        );

        const note = new Note("Active.md", "Active", "active body", ["Linked.md"]);
        const results = await finder.findSimilarNotes(note, 5);

        // Linked note is no longer filtered out
        const linked = results.find((r) => r.path === "Linked.md");
        const unlinked = results.find((r) => r.path === "Unlinked.md");
        expect(linked).toBeDefined();
        expect(linked?.isLinked).toBe(true);
        expect(unlinked?.isLinked).toBe(false);

        // Only the active note itself is excluded from search
        expect(capturedExclude).toEqual(["Active.md"]);
    });
});

describe("SimilarNoteFinder ad-hoc embedding guard (frontmatter-exclusion spec §2.1)", () => {
    function makeFinder(indexed: NoteChunk[]) {
        const repo: Partial<NoteChunkRepository> = {
            getByPath: vi.fn(async () => indexed),
            findSimilarChunks: vi.fn(async () => []),
        };
        const chunking: Partial<NoteChunkingService> = {
            split: vi.fn(async (n: Note) => [chunk(n.path, n.content)]),
        };
        const embedding: Partial<EmbeddingService> = {
            embedText: vi.fn(async () => [1, 0, 0]),
            embedTexts: vi.fn(async (texts: string[]) =>
                texts.map(() => [1, 0, 0])
            ),
        };
        const finder = new SimilarNoteFinder(
            repo as NoteChunkRepository,
            chunking as NoteChunkingService,
            embedding as EmbeddingService
        );
        return { finder, embedding };
    }

    it("does not embed on the fly when ad-hoc embedding is disallowed", async () => {
        const { finder, embedding } = makeFinder([]);
        const note = new Note("Private/diary.md", "diary", "SECRET BODY", []);
        const results = await finder.findSimilarNotes(note, 5, {
            allowAdHocEmbedding: false,
        });
        expect(results).toEqual([]);
        expect(embedding.embedText).not.toHaveBeenCalled();
        expect(embedding.embedTexts).not.toHaveBeenCalled();
    });

    it("still embeds on the fly by default", async () => {
        const { finder, embedding } = makeFinder([]);
        const note = new Note("New.md", "New", "body", []);
        await finder.findSimilarNotes(note, 5);
        expect(embedding.embedTexts).toHaveBeenCalledTimes(1);
        expect(embedding.embedText).not.toHaveBeenCalled();
    });

    it("embeds every chunk of an unindexed note in one batch call", async () => {
        const repo: Partial<NoteChunkRepository> = {
            getByPath: vi.fn(async () => []),
            findSimilarChunks: vi.fn(async () => []),
        };
        const chunking: Partial<NoteChunkingService> = {
            split: vi.fn(async (n: Note) => [
                new NoteChunk(n.path, n.title, "first part", 0, 3, []),
                new NoteChunk(n.path, n.title, "second part", 1, 3, []),
                new NoteChunk(n.path, n.title, "third part", 2, 3, []),
            ]),
        };
        const embedTexts = vi.fn(async (texts: string[]) =>
            texts.map((_, i) => [i, 0, 0])
        );
        const embedText = vi.fn(async () => [9, 9, 9]);
        const finder = new SimilarNoteFinder(
            repo as NoteChunkRepository,
            chunking as NoteChunkingService,
            { embedText, embedTexts } as unknown as EmbeddingService
        );
        await finder.findSimilarNotes(new Note("Long.md", "Long", "x", []), 5);

        expect(embedText).not.toHaveBeenCalled();
        expect(embedTexts).toHaveBeenCalledTimes(1);
        // Title rides only on the first chunk, order preserved.
        expect(embedTexts.mock.calls[0][0]).toEqual([
            "Long\n\nfirst part",
            "second part",
            "third part",
        ]);
        // Each chunk is searched with its own vector, in order.
        const searched = (
            repo.findSimilarChunks as ReturnType<typeof vi.fn>
        ).mock.calls.map((c) => c[0]);
        expect(searched).toEqual([
            [0, 0, 0],
            [1, 0, 0],
            [2, 0, 0],
        ]);
    });
});

describe("SimilarNoteFinder search status (panel-empty-states spec)", () => {
    function makeFinder(embedText: () => Promise<number[]>) {
        const repo: Partial<NoteChunkRepository> = {
            getByPath: vi.fn(async () => []),
            findSimilarChunks: vi.fn(async () => []),
        };
        const chunking: Partial<NoteChunkingService> = {
            split: vi.fn(async (n: Note) => [chunk(n.path, n.content)]),
        };
        const embedding: Partial<EmbeddingService> = {
            embedTexts: vi.fn(async (texts: string[]) =>
                Promise.all(texts.map(() => embedText()))
            ),
        };
        return new SimilarNoteFinder(
            repo as NoteChunkRepository,
            chunking as NoteChunkingService,
            embedding as EmbeddingService
        );
    }
    const ok = async () => [1, 0, 0];

    it("reports empty content", async () => {
        const r = await makeFinder(ok).findSimilarNotesWithStatus(
            new Note("Blank.md", "Blank", "", [])
        );
        expect(r).toEqual({ notes: [], status: "empty-content" });
    });

    it("reports a skipped ad-hoc embedding", async () => {
        const r = await makeFinder(ok).findSimilarNotesWithStatus(
            new Note("Private/d.md", "d", "body", []),
            5,
            { allowAdHocEmbedding: false }
        );
        expect(r.status).toBe("ad-hoc-disallowed");
    });

    it("an empty excluded note under a cloud provider reports the skip, not empty content", async () => {
        const r = await makeFinder(ok).findSimilarNotesWithStatus(
            new Note("Private/d.md", "d", "", []),
            5,
            { allowAdHocEmbedding: false }
        );
        expect(r).toEqual({ notes: [], status: "ad-hoc-disallowed" });
    });

    it("reports a failed embedding with its error", async () => {
        const error = new Error("model not loaded");
        const r = await makeFinder(async () => {
            throw error;
        }).findSimilarNotesWithStatus(new Note("N.md", "N", "body", []));
        expect(r).toEqual({ notes: [], status: "embedding-failed", error });
    });

    it("reports ok when the search ran, even with no results", async () => {
        const r = await makeFinder(ok).findSimilarNotesWithStatus(
            new Note("N.md", "N", "body", [])
        );
        expect(r).toEqual({ notes: [], status: "ok" });
    });
});

describe("SimilarNoteFinder ranking across query chunks", () => {
    it("keeps each note's best match once and sorts notes by that score", async () => {
        const queryChunks = [
            new NoteChunk("Active.md", "Active", "first part", 0, 2, [1, 0, 0]),
            new NoteChunk("Active.md", "Active", "second part", 1, 2, [0, 1, 0]),
        ];
        // Each query chunk matches the same two notes with different scores.
        const byQuery: Record<string, { chunk: NoteChunk; score: number }[]> = {
            "1,0,0": [
                { chunk: chunk("A.md", "a body"), score: 0.4 },
                { chunk: chunk("B.md", "b body"), score: 0.8 },
            ],
            "0,1,0": [
                { chunk: chunk("A.md", "a body"), score: 0.9 },
                { chunk: chunk("B.md", "b body"), score: 0.3 },
            ],
        };
        const repo: Partial<NoteChunkRepository> = {
            getByPath: vi.fn(async () => queryChunks),
            findSimilarChunks: vi.fn(async (emb: number[]) => byQuery[emb.join(",")]),
        };
        const finder = new SimilarNoteFinder(
            repo as NoteChunkRepository,
            { split: vi.fn() } as unknown as NoteChunkingService,
            {} as EmbeddingService
        );

        const note = new Note("Active.md", "Active", "first part second part", []);
        const results = await finder.findSimilarNotes(note, 5);

        expect(results.map((r) => [r.path, r.similarity, r.sourceChunk])).toEqual([
            ["A.md", 0.9, "second part"],
            ["B.md", 0.8, "first part"],
        ]);
    });
});
