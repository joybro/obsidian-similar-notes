import { describe, expect, test, vi } from "vitest";
import { NoteIndexingService } from "../NoteIndexingService";
import { Note } from "@/domain/model/Note";
import { MarkdownNoteChunkingService } from "@/infrastructure/MarkdownNoteChunkingService";
import type { NoteChange } from "@/infrastructure/noteChangeQueue";

// semantic-chunk-size spec: chunkSize = min(SEMANTIC_CHUNK_TOKENS, getMaxTokens())
// bounds each chunk's own text. Chunk 0 is then sent with the title prefixed
// (`${title}\n\n${content}`), so its embedding input may exceed getMaxTokens()
// by the prefix; the provider truncates that tail (spec: "Chunk 0 and its
// title prefix"). This pins both halves against the text handed to embedTexts.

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
        replaceByPath: vi.fn(async () => undefined),
        count: vi.fn(async () => 0),
    };
    const queue = {
        holdFiltered: () => {},
        contentPatterns: () => [],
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
            dropCachedLists: vi.fn(),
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

describe("embedding inputs vs the model limit", () => {
    test("chunks stay within getMaxTokens; chunk 0 exceeds it only by its title prefix", async () => {
        // ~300 tokens: more than one chunk at the 200-token limit, so the cap
        // binds (a chunker that ignored getMaxTokens would emit one chunk).
        const body = ("word ".repeat(60)).trim(); // 299 chars
        const title = "A fairly long note title";
        const { chunking, embedded, process } = makeWorld(`${title}.md`, body);
        await chunking.init();
        await process({ path: `${title}.md`, reason: "new", mtime: 1 });

        expect(embedded).toHaveLength(1);
        const prefix = `${title}\n\n`;
        // Chunk inputs plus the title vector, which rides last in the batch.
        const inputs = embedded[0];
        expect(inputs.length).toBeGreaterThanOrEqual(3);
        expect(inputs[inputs.length - 1]).toBe(title);
        const chunkInputs = inputs.slice(0, -1);
        expect(chunkInputs[0].startsWith(prefix)).toBe(true);
        const contents = [chunkInputs[0].slice(prefix.length), ...chunkInputs.slice(1)];
        for (const c of contents) {
            expect(c.length).toBeLessThanOrEqual(MAX_TOKENS);
        }
        expect(chunkInputs[0].length).toBeLessThanOrEqual(MAX_TOKENS + prefix.length);
    });
});
