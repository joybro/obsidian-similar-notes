import "fake-indexeddb/auto";
import { requestUrl, type RequestUrlParam } from "obsidian";
import { EMPTY } from "rxjs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { OramaWorker } from "@/adapter/orama/OramaDatabase";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { NoteChunk } from "@/domain/model/NoteChunk";
import { EmbeddingService } from "@/domain/service/EmbeddingService";
import type { NoteChange } from "@/infrastructure/noteChangeQueue";
import { NoteIndexingService } from "../NoteIndexingService";

// Only the HTTP boundary is faked: Obsidian's requestUrl. The provider,
// EmbeddingService, NoteIndexingService and the Orama + IndexedDB store are
// real; the queue and errored store are small recording fakes.
vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestUrl: vi.fn(),
}));

// The built-in provider is never used here; its worker module needs build
// defines that only the bundler injects.
vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));

// The first-failure Notice is a side effect, not part of the routing contract.
vi.mock("@/utils/errorHandling", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/errorHandling")>()),
    showNoteErrorNotice: vi.fn(),
}));

type Server = (body: Record<string, unknown>, url: string) => unknown;

function serve(server: Server) {
    vi.mocked(requestUrl).mockImplementation(((param: RequestUrlParam) => {
        const body = JSON.parse(param.body as string) as Record<string, unknown>;
        const json = server(body, param.url);
        return Promise.resolve({
            status: 200,
            headers: {},
            arrayBuffer: new ArrayBuffer(0),
            json,
            text: JSON.stringify(json),
        });
    }) as unknown as typeof requestUrl);
}

const vec = (dim: number, seed: number) =>
    Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : seed / 10));

function openaiResponse(inputs: string[], dim: number) {
    return {
        object: "list",
        model: "m",
        data: inputs.map((_, index) => ({
            object: "embedding",
            index,
            embedding: vec(dim, index + 1),
        })),
    };
}

function inputsOf(body: Record<string, unknown>): string[] {
    const input = body.input;
    return Array.isArray(input) ? (input as string[]) : [input as string];
}

const settings = {
    modelProvider: "openai",
    openaiUrl: "http://localhost:1234/v1",
    openaiModel: "local-embed",
    openaiMaxTokens: 512,
    includeFrontmatter: false,
    excludeRegexPatterns: [],
} as unknown as SimilarNotesSettings;

const BODY = ["alpha section", "beta section", "gamma section"];

async function makeIndexer(vectorSize: number) {
    const embeddingService = new EmbeddingService();
    await embeddingService.switchProvider(settings);
    expect(embeddingService.getVectorSize()).toBe(vectorSize);

    const db = new OramaWorker();
    await db.init(vectorSize, `provider-batch-${Math.random()}`, false);
    const chunkRepository = {
        removeByPath: (p: string) => db.removeByPath(p),
        putMulti: (chunks: NoteChunk[]) =>
            db.putMulti(chunks.map((c) => c.toDTO())),
        replaceByPath: (path: string, chunks: NoteChunk[]) =>
            db.replaceByPath(path, chunks.map((chunk) => chunk.toDTO())),
        count: () => db.count(),
    };

    const processed: NoteChange[] = [];
    const requeued: NoteChange[] = [];
    const queue = {
        getReadyChanges$: () => EMPTY,
        getFileChangeCount: () => 0,
        holdFiltered: () => {},
        contentPatterns: () => [],
        getIndexableTextHash: () => undefined,
        clearIndexableTextHash: () => Promise.resolve(),
        markNoteChangeProcessed: (c: NoteChange) => {
            processed.push(c);
            return Promise.resolve();
        },
        requeue: (c: NoteChange) => {
            requeued.push(c);
        },
    };
    const errored = new Map<string, unknown>();
    const erroredStore = {
        get: (p: string) => errored.get(p),
        set: (p: string, v: unknown) => {
            errored.set(p, v);
            return Promise.resolve();
        },
        delete: (p: string) => {
            errored.delete(p);
            return Promise.resolve();
        },
    };
    const noteRepository = {
        findByPath: () =>
            Promise.resolve({
                path: "note.md",
                title: "note",
                content: BODY.join("\n\n"),
            }),
    };
    const chunking = {
        split: () =>
            Promise.resolve(
                BODY.map(
                    (content, i) =>
                        new NoteChunk("note.md", "note", content, i, BODY.length, [])
                )
            ),
    };
    const service = new NoteIndexingService(
        noteRepository as never,
        chunkRepository as never,
        queue as never,
        chunking as never,
        embeddingService,
        {
            emitNoteBottomViewModelFromPath: vi.fn(),
            dropCachedLists: vi.fn(),
            refreshCachedNoteMetadataFromPath: vi.fn(),
        } as never,
        { get: () => settings } as never,
        {
            workspace: { getActiveFile: () => null },
            vault: { getFileByPath: () => null },
            metadataCache: { getFileCache: () => null },
        } as never,
        erroredStore as never
    );
    const processChange = (c: NoteChange) =>
        (
            service as unknown as {
                processChange: (c: NoteChange) => Promise<void>;
            }
        ).processChange(c);
    return { db, processChange, processed, requeued, errored };
}

beforeEach(() => {
    vi.mocked(requestUrl).mockReset();
});

// The contract under test: NoteIndexingService maps embeddings back to chunks
// by array index (docs/ollama-embedding-sizing-spec.md, Batching: "a short
// response would silently misalign vectors with chunks"), and every failure
// must reach the attempts machinery instead of the success path
// (docs/indexing-status-spec.md §6: "nothing downstream may swallow them",
// and NoteIndexingService's own comment: swallowing "made a failed note take
// the success path and get recorded as Indexed with zero chunks (#45/#46)").
// So a note is either stored whole or routed to retry/Errored, never marked
// processed with rows missing.
describe("provider batch integrity: a note is stored whole or fails visibly", () => {
    // OpenAIClient.embedTexts (and GeminiClient.embedTexts) do not check the
    // embedding count against the input count, as OllamaClient does. The
    // missing vectors become chunks without an embedding, which
    // OramaDatabase.putMulti now rejects, so the note fails visibly. Before
    // that it skipped them with a log line: storedWhole false, processed 1,
    // failedVisibly false.
    test(
        "OpenAI-compatible server answering a batch with fewer embeddings than inputs",
        async () => {
            serve((body) => {
                const inputs = inputsOf(body);
                // Load probe ("test") is answered normally; the note batch
                // gets one embedding back for four inputs.
                return openaiResponse(inputs.slice(0, 1), 4);
            });
            const { db, processChange, processed, requeued, errored } =
                await makeIndexer(4);

            await processChange({ path: "note.md", reason: "modified", mtime: 1 });

            const stored = await db.getByPath("note.md");
            const failedVisibly = requeued.length > 0 || errored.size > 0;
            const storedWhole = stored.length === BODY.length + 1; // body + title row
            expect({ failedVisibly, storedWhole, processed: processed.length }).toEqual(
                failedVisibly
                    ? { failedVisibly: true, storedWhole: false, processed: 0 }
                    : { failedVisibly: false, storedWhole: true, processed: 1 }
            );
        }
    );

    // OramaDatabase.putMulti used to drop chunks whose vector length did not
    // match the index instead of throwing: storedRows 0, markedProcessed 1,
    // failedVisibly false.
    test(
        "OpenAI-compatible server whose vector size changed after the model was loaded",
        async () => {
            let dim = 4;
            serve((body) => openaiResponse(inputsOf(body), dim));
            const { db, processChange, processed, requeued, errored } =
                await makeIndexer(4);
            // e.g. a different model now loaded behind the same name on a
            // local server: every vector of the note has the wrong length.
            dim = 3;

            await processChange({ path: "note.md", reason: "modified", mtime: 1 });

            const stored = await db.getByPath("note.md");
            const failedVisibly = requeued.length > 0 || errored.size > 0;
            expect({
                failedVisibly,
                storedRows: stored.length,
                markedProcessed: processed.length,
            }).toEqual({ failedVisibly: true, storedRows: 0, markedProcessed: 0 });
        }
    );

    test("a rejected edit keeps the previous body and title in the index", async () => {
        let dim = 4;
        serve((body) => openaiResponse(inputsOf(body), dim));
        const { db, processChange, processed, requeued } = await makeIndexer(4);
        await processChange({ path: "note.md", reason: "modified", mtime: 1 });
        const previous = await db.getByPath("note.md");
        expect(previous).toHaveLength(BODY.length + 1);

        dim = 3;
        await processChange({ path: "note.md", reason: "modified", mtime: 2 });

        expect(requeued).toHaveLength(1);
        expect(processed.map((change) => change.mtime)).toEqual([1]);
        expect(await db.getByPath("note.md")).toEqual(previous);
        expect(await db.count()).toBe(BODY.length);
    });
});
