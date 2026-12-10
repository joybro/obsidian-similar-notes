import { describe, expect, test, vi } from "vitest";
import { NoteIndexingService } from "../NoteIndexingService";
import { Note } from "@/domain/model/Note";
import { MarkdownNoteChunkingService } from "@/infrastructure/MarkdownNoteChunkingService";
import type { NoteChange } from "@/infrastructure/noteChangeQueue";

// semantic-chunk-size spec: chunkSize = min(SEMANTIC_CHUNK_TOKENS, getMaxTokens())
// so that no embedding input exceeds what the model can embed. Chunk 0 is sent
// with the title prefixed (`${title}\n\n${content}`); this checks the text
// actually handed to embedTexts, not the chunk alone.

const MAX_TOKENS = 200;

function makeWorld(path: string, content: string) {
    const embedded: string[][] = [];
    const embeddingService = {
        embedTexts: vi.fn(async (texts: string[]) => {
            embedded.push(texts);
            return texts.map(() => [1, 0]);
        }),
        // One token per UTF-16 code unit, so sizes are directly assertable.
        countTokens: vi.fn(async (text: string) => text.length),
        getMaxTokens: vi.fn(() => MAX_TOKENS),
    };
    const chunking = new MarkdownNoteChunkingService(
        embeddingService as never
    );
    const repo = {
        removeByPath: vi.fn(async () => true),
        putMulti: vi.fn(async () => undefined),
        count: vi.fn(async () => 0),
    };
    const queue = {
        getIndexableTextHash: vi.fn(() => undefined),
        clearIndexableTextHash: vi.fn(async () => undefined),
        markNoteChangeProcessed: vi.fn(async () => undefined),
        requeue: vi.fn(),
        getFileChangeCount: vi.fn(() => 0),
    };
    const noteRepository = {
        findByPath: vi.fn(async (p: string) =>
            p === path
                ? new Note(p, p.replace(/\.md$/, ""), content, [])
                : null
        ),
    };
    const service = new NoteIndexingService(
        noteRepository as never,
        repo as never,
        queue as never,
        chunking,
        embeddingService as never,
        {
            emitNoteBottomViewModelFromPath: vi.fn(),
            refreshCachedNoteMetadataFromPath: vi.fn(async () => true),
        } as never,
        {
            get: () => ({
                includeFrontmatter: false,
                excludeRegexPatterns: [],
                excludeFrontmatterRules: [],
            }),
        } as never,
        {
            workspace: { getActiveFile: () => null },
            vault: { getFileByPath: () => null },
            metadataCache: { getFileCache: () => null },
        } as never,
        { get: vi.fn(), set: vi.fn(), delete: vi.fn() } as never
    );
    const process = (change: NoteChange) =>
        (
            service as unknown as {
                processChange: (c: NoteChange) => Promise<void>;
            }
        ).processChange(change);
    return { chunking, embedded, process };
}

describe("embedding inputs stay within the model limit", () => {
    // Known gap, not fixed yet: the chunker sizes chunk 0 without the title
    // prefix, so the prefixed text sent to embedTexts can exceed
    // getMaxTokens(). Fixing it changes chunk boundaries or embedded
    // text, which needs a re-index decision (markdown-splitter spec). Flip to
    // `test` when fixed.
    test.fails("chunk 0 with its title prefix does not exceed getMaxTokens", async () => {
        // One paragraph just under the chunk size: the splitter keeps it as a
        // single chunk of 189 tokens, inside the 200-token limit on its own.
        const body = ("word ".repeat(38)).trim(); // 189 chars
        const { chunking, embedded, process } = makeWorld(
            "A fairly long note title.md",
            body
        );
        await chunking.init();
        await process({
            path: "A fairly long note title.md",
            reason: "new",
            mtime: 1,
        });

        expect(embedded).toHaveLength(1);
        const lengths = embedded[0].map((t) => t.length);
        for (const len of lengths) {
            expect(len).toBeLessThanOrEqual(MAX_TOKENS);
        }
    });
});
