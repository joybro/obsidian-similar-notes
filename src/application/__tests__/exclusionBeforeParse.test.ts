import type { TFile } from "obsidian";
import { EMPTY, Subject } from "rxjs";
import { describe, expect, test, vi } from "vitest";
import { NoteChunk } from "@/domain/model/NoteChunk";
import { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import type { NoteChange } from "@/infrastructure/noteChangeQueue";
import { VaultNoteRepository } from "@/infrastructure/VaultNoteRepository";
import { exclusionRulesOf, noteExclusionCheck, type ExclusionRules } from "@/utils/noteExclusion";
import { NoteIndexingService } from "../NoteIndexingService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

// What reaches the embedding provider while Obsidian has not parsed a note's
// properties yet (getFileCache gives null) or still holds the ones it had
// before the last write. The vault and the provider are fakes, the rest of the
// path from the note file to embedTexts is the real one.

const PRIVATE = "---\nprivate: true\n---\nSECRET BODY";
type Cache = { frontmatter?: object; frontmatterPosition?: object } | null;

const NOT_PARSED: Cache = null;
const NO_PROPERTIES: Cache = {};
const PARSED: Cache = {
    frontmatter: { private: true },
    frontmatterPosition: { end: { line: 2 } },
};

function setUp(text: string, cache: Cache, options: { provider?: string; rules?: string[]; before?: ExclusionRules; includeFrontmatter?: boolean } = {}) {
    const settings = {
        modelProvider: options.provider ?? "openai",
        includeFrontmatter: options.includeFrontmatter ?? false,
        excludeFolderPatterns: [] as string[],
        excludeRegexPatterns: [] as string[],
        excludeFrontmatterRules: options.rules ?? ["private"],
        rulesBeforeTyping: options.before,
        minSimilarityThreshold: 0,
        sidebarResultCount: 10,
        bottomResultCount: 5,
    };
    const file = { path: "Diary.md", basename: "Diary", stat: { mtime: 1 } } as TFile;
    const app = {
        workspace: { getActiveFile: () => null },
        vault: { getFileByPath: () => file, cachedRead: vi.fn(async () => text) },
        metadataCache: { getFileCache: () => cache, resolvedLinks: {} },
    };
    const sent: string[] = [];
    const embedding = {
        embedTexts: async (texts: string[]) => {
            sent.push(...texts);
            return texts.map(() => [1]);
        },
    };
    const chunking = {
        split: async (note: { path: string; title: string; content: string }) =>
            [new NoteChunk(note.path, note.title, note.content, 0, 1, [])],
    };
    const chunks = {
        getByPath: async () => [],
        findSimilarChunks: async () => [],
        removeByPath: vi.fn(async () => undefined),
        replaceByPath: vi.fn(async () => undefined),
        count: async () => 0,
    };
    const settingsService = { get: () => settings, getNewSettingsObservable: () => new Subject() };
    const notes = new VaultNoteRepository(app as never);
    const queue = {
        getReadyChanges$: () => EMPTY,
        getFileChangeCount: () => 0,
        getIndexableTextHash: () => undefined,
        clearIndexableTextHash: async () => undefined,
        holdExcluded: vi.fn(),
        holdFiltered: vi.fn(),
        contentPatterns: () => [settings.excludeRegexPatterns],
        markNoteChangeProcessed: vi.fn(async () => undefined),
        requeue: vi.fn(),
    };
    const service = new NoteIndexingService(
        notes, chunks as never, queue as never, chunking as never, embedding as never,
        { emitNoteBottomViewModelFromPath: vi.fn(), dropCachedLists: vi.fn() } as never,
        settingsService as never, app as never,
        { get: () => undefined, set: vi.fn(), delete: vi.fn() } as never
    );
    const coordinator = new SimilarNoteCoordinator(
        app.vault as never, notes,
        new SimilarNoteFinder(chunks as never, chunking as never, embedding as never),
        settingsService as never,
        noteExclusionCheck(app as never, settingsService)
    );
    return {
        sent, queue, app,
        index: (change: Partial<NoteChange> = {}) =>
            (service as unknown as { processChange(c: NoteChange): Promise<unknown> })
                .processChange({ path: file.path, reason: "new", mtime: 1, ...change }),
        open: () => coordinator.getSimilarNotes(file),
    };
}

describe("indexing a note", () => {
    test.each<[string, Cache]>([
        ["not parsed yet", NOT_PARSED],
        ["parsed before the property was written", NO_PROPERTIES],
        ["parsed", PARSED],
    ])("that a rule excludes sends nothing: %s", async (_name, cache) => {
        const { index, sent, queue } = setUp(PRIVATE, cache);
        await index();
        expect(sent).toEqual([]);
        expect(queue.requeue).not.toHaveBeenCalled();
        expect(queue.markNoteChangeProcessed).toHaveBeenCalledWith({ path: "Diary.md", reason: "deleted" });
    });

    test("that is not parsed yet and that no rule excludes is sent without its frontmatter", async () => {
        const { index, sent } = setUp("---\ntopic: tea\n---\nGreen tea", NOT_PARSED);
        await index();
        expect(sent).toEqual(["Diary\n\nGreen tea", "Diary"]);
    });

    test("that is not parsed yet keeps the frontmatter when the user includes it", async () => {
        const text = "---\ntopic: tea\n---\nGreen tea";
        const { index, sent } = setUp(text, NOT_PARSED, { includeFrontmatter: true });
        await index();
        expect(sent).toEqual([`Diary\n\n${text}`, "Diary"]);
    });

    test("that is not parsed yet and has no frontmatter is sent as it is", async () => {
        const { index, sent } = setUp("Green tea", NOT_PARSED);
        await index();
        expect(sent).toEqual(["Diary\n\nGreen tea", "Diary"]);
    });
});

describe("opening a note that is not in the index", () => {
    test.each<[string, string, Cache]>([
        ["openai", "not parsed yet", NOT_PARSED],
        ["gemini", "not parsed yet", NOT_PARSED],
        ["openai", "parsed before the property was written", NO_PROPERTIES],
        ["openai", "parsed", PARSED],
    ])("that a rule excludes sends nothing to %s: %s", async (provider, _name, cache) => {
        const { open, sent } = setUp(PRIVATE, cache, { provider });
        await open();
        expect(sent).toEqual([]);
    });

    // Settings are saved at every key: `private` is cut to `priv` on the way to another rule.
    test.each<[string, Partial<ExclusionRules>, Cache]>([
        ["its property rule", { excludeFrontmatterRules: ["private"] }, PARSED],
        ["its property rule, not parsed yet", { excludeFrontmatterRules: ["private"] }, NOT_PARSED],
        ["its path rule", { excludeFolderPatterns: ["Diary*"] }, NOT_PARSED],
    ])("sends nothing while %s is being changed", async (_name, before, cache) => {
        const { open, index, sent } = setUp(PRIVATE, cache, { rules: ["priv"], before: exclusionRulesOf(before) });
        await open();
        await index();
        expect(sent).toEqual([]);
    });

    test("that a rule excludes is still searched with a local model", async () => {
        const { open, sent } = setUp(PRIVATE, NOT_PARSED, { provider: "builtin" });
        await open();
        expect(sent).toEqual(["Diary\n\nSECRET BODY"]);
    });

    test("that no rule excludes is searched with a cloud provider", async () => {
        const { open, sent } = setUp("---\ntopic: tea\n---\nGreen tea", NOT_PARSED);
        await open();
        expect(sent).toEqual(["Diary\n\nGreen tea"]);
    });

    test("without rules reads the note once", async () => {
        const { open, app } = setUp("Green tea", NOT_PARSED, { rules: [] });
        await open();
        expect(app.vault.cachedRead).toHaveBeenCalledTimes(1);
    });
});
