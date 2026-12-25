import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import type { TFile, Vault } from "obsidian";
import { BehaviorSubject, Subject, firstValueFrom } from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { emptyStateText } from "@/components/emptyStateText";
import { DOWNLOAD_GRACE_MS, ModelLoadGate } from "../ModelLoadGate";
import { withUnreachableAdvice } from "@/utils/noConnection";
import { MissingApiKeyError } from "@/domain/service/missingApiKey";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";
import type {
    SettingsService,
    SimilarNotesSettings,
} from "../SettingsService";

function makeFile(path: string, mtime = 1): TFile {
    return {
        path,
        basename: path.replace(/\.md$/, ""),
        extension: path.split(".").pop() ?? "",
        stat: { mtime, ctime: mtime, size: 1 },
    } as unknown as TFile;
}

function makeSettings(
    overrides: Partial<SimilarNotesSettings> = {}
): SimilarNotesSettings {
    return {
        modelProvider: "builtin",
        modelId: "test-model",
        includeFrontmatter: false,
        showSourceChunk: false,
        showLinkButton: false,
        useGPU: false,
        excludeFolderPatterns: [],
        excludeRegexPatterns: [],
        regexpTestInputText: "",
        noteDisplayMode: "smart",
        showAtBottom: true,
        sidebarResultCount: 10,
        bottomResultCount: 5,
        minSimilarityThreshold: 0,
        indexingDelaySeconds: 1,
        ...overrides,
    };
}

describe("SimilarNoteCoordinator", () => {
    let vault: Vault;
    let noteRepository: NoteRepository;
    let similarNoteFinder: SimilarNoteFinder;
    let settingsService: SettingsService;
    let settings: SimilarNotesSettings;

    let settingsChange$: Subject<Partial<SimilarNotesSettings>>;

    beforeEach(() => {
        settings = makeSettings();
        settingsChange$ = new Subject<Partial<SimilarNotesSettings>>();

        vault = {
            getFileByPath: vi.fn((path: string) => makeFile(path)),
        } as unknown as Vault;

        noteRepository = {
            findByFile: vi.fn().mockResolvedValue({
                path: "open.md",
                title: "open",
                content: "",
                links: [],
            }),
            findByPath: vi.fn(),
            getLinkedPaths: vi.fn().mockResolvedValue([]),
        };

        const findSimilarNotes = vi.fn().mockResolvedValue([]);
        similarNoteFinder = {
            findSimilarNotes,
            // Tests stub findSimilarNotes; the status variant reports "ok"
            // around it unless a test overrides it.
            findSimilarNotesWithStatus: vi.fn(
                async (...args: unknown[]) => ({
                    notes: await findSimilarNotes(...args),
                    status: "ok",
                })
            ),
        } as unknown as SimilarNoteFinder;

        settingsService = {
            get: vi.fn(() => settings),
            getNewSettingsObservable: vi.fn(() => settingsChange$),
        } as unknown as SettingsService;
    });

    test("updates the link button setting in the current view without a new search", async () => {
        const coord = new SimilarNoteCoordinator(vault, noteRepository, similarNoteFinder, settingsService);
        await coord.onFileOpen(makeFile("open.md"));
        expect((await firstValueFrom(coord.getNoteBottomViewModelObservable())).showLinkButton).toBe(false);
        vi.mocked(similarNoteFinder.findSimilarNotes).mockClear();
        settings.showLinkButton = true;
        settingsChange$.next({ showLinkButton: true });
        expect((await firstValueFrom(coord.getNoteBottomViewModelObservable())).showLinkButton).toBe(true);
        expect(similarNoteFinder.findSimilarNotes).not.toHaveBeenCalled();
        await coord.onFileOpen(null);
        expect((await firstValueFrom(coord.getNoteBottomViewModelObservable())).showLinkButton).toBe(true);
    });

    test("carries link button settings through loading and download states", async () => {
        settings.showLinkButton = true;
        const coord = new SimilarNoteCoordinator(vault, noteRepository, similarNoteFinder, settingsService);
        const view = () => firstValueFrom(coord.getNoteBottomViewModelObservable());
        expect(await view()).toMatchObject({ showLinkButton: true, emptyReason: { kind: "loading" } });
        coord.setWaiting({ kind: "downloading", percent: 40 });
        await coord.onFileOpen(makeFile("open.md"));
        expect(await view()).toMatchObject({ showLinkButton: true, emptyReason: { kind: "downloading", percent: 40 } });
        expect(similarNoteFinder.findSimilarNotes).not.toHaveBeenCalled();
        settings.showLinkButton = false;
        settingsChange$.next({ showLinkButton: false });
        expect(await view()).toMatchObject({ showLinkButton: false, emptyReason: { kind: "downloading", percent: 40 } });
        await coord.onFileOpen(null);
        expect(await view()).toMatchObject({ showLinkButton: false, emptyReason: { kind: "no-note" } });
    });

    describe("title property (title-property spec)", () => {
        const neighbor = {
            path: "202412150931.md",
            title: "202412150931",
            similarity: 0.9,
            similarChunk: "chunk",
            sourceChunk: "source",
        };
        const titles: Record<string, string> = {
            "202412150931.md": "Readable title",
        };
        const titleOf = (file: TFile, fallback: string) =>
            settings.titleProperty ? (titles[file.path] ?? fallback) : fallback;
        const rowTitles = async (coord: SimilarNoteCoordinator) =>
            (await firstValueFrom(coord.getNoteBottomViewModelObservable()))
                .similarNoteEntries.map((e) => e.title);

        test("rows show the file name when no property is set", async () => {
            vi.mocked(similarNoteFinder.findSimilarNotes).mockResolvedValue([neighbor]);
            const coord = new SimilarNoteCoordinator(
                vault, noteRepository, similarNoteFinder, settingsService, () => false, titleOf
            );
            await coord.onFileOpen(makeFile("open.md"));
            expect(await rowTitles(coord)).toEqual(["202412150931"]);
        });

        test("setting the property re-searches the open note and shows the property title", async () => {
            vi.mocked(similarNoteFinder.findSimilarNotes).mockResolvedValue([neighbor]);
            const coord = new SimilarNoteCoordinator(
                vault, noteRepository, similarNoteFinder, settingsService, () => false, titleOf
            );
            await coord.onFileOpen(makeFile("open.md"));
            expect(await rowTitles(coord)).toEqual(["202412150931"]);

            settings.titleProperty = "title";
            settingsChange$.next({ titleProperty: "title" });
            await vi.waitFor(async () =>
                expect(await rowTitles(coord)).toEqual(["Readable title"])
            );

            // Clearing the field goes back to file names (no stale cached list).
            settings.titleProperty = "";
            settingsChange$.next({ titleProperty: "" });
            await vi.waitFor(async () =>
                expect(await rowTitles(coord)).toEqual(["202412150931"])
            );
        });
    });

    describe("#39.1: sidebar should not show stale results when the active note is closed", () => {
        test("before any file-open is handled the model says results are still being looked for", () => {
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );
            let first: { currentFile: unknown; emptyReason?: { kind: string } } | undefined;
            const sub = coord
                .getNoteBottomViewModelObservable()
                .subscribe((m) => {
                    first ??= m;
                });
            sub.unsubscribe();
            expect(first?.currentFile).toBeNull();
            expect(first?.emptyReason?.kind).toBe("loading");
        });

        test("onFileOpen(null) emits a model with currentFile=null and an empty result list", async () => {
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            // Prime the sidebar with results for some file.
            const opened = makeFile("open.md");
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValueOnce([
                {
                    path: "neighbor.md",
                    title: "neighbor",
                    similarity: 0.9,
                    similarChunk: "chunk",
                    sourceChunk: "source",
                },
            ]);
            (vault.getFileByPath as ReturnType<typeof vi.fn>).mockReturnValue(
                makeFile("neighbor.md")
            );
            await coord.onFileOpen(opened);

            // Capture every emission from now on.
            const seen: Array<{
                currentFile: unknown;
                count: number;
                reason: unknown;
            }> = [];
            const sub = coord
                .getNoteBottomViewModelObservable()
                .subscribe((m) => {
                    seen.push({
                        currentFile: m.currentFile,
                        count: m.similarNoteEntries.length,
                        reason: m.emptyReason?.kind,
                    });
                });

            // BehaviorSubject replays the latest value on subscribe — that's the
            // primed "opened" emission. Drop it; we care about what onFileOpen(null) emits next.
            seen.length = 0;

            // The user closes the note. Obsidian fires file-open(null).
            await coord.onFileOpen(null);

            sub.unsubscribe();

            expect(seen).toHaveLength(1);
            expect(seen[0].currentFile).toBeNull();
            expect(seen[0].count).toBe(0);
            expect(seen[0].reason).toBe("no-note");
        });

        test("onFileOpen(non-markdown file) also clears the sidebar instead of keeping prior results", async () => {
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            await coord.onFileOpen(makeFile("open.md"));

            const seen: Array<{ currentFile: unknown; count: number }> = [];
            const sub = coord
                .getNoteBottomViewModelObservable()
                .subscribe((m) => {
                    seen.push({
                        currentFile: m.currentFile,
                        count: m.similarNoteEntries.length,
                    });
                });
            seen.length = 0;

            // User focuses a PDF in another leaf.
            await coord.onFileOpen(makeFile("attachment.pdf"));

            sub.unsubscribe();

            expect(seen).toHaveLength(1);
            expect(seen[0].currentFile).toBeNull();
            expect(seen[0].count).toBe(0);
        });
    });

    describe("#39.2: minimum similarity threshold filter", () => {
        const neighbors = [
            {
                path: "high.md",
                title: "high",
                similarity: 0.9,
                similarChunk: "h-chunk",
                sourceChunk: "h-src",
            },
            {
                path: "mid.md",
                title: "mid",
                similarity: 0.55,
                similarChunk: "m-chunk",
                sourceChunk: "m-src",
            },
            {
                path: "low.md",
                title: "low",
                similarity: 0.2,
                similarChunk: "l-chunk",
                sourceChunk: "l-src",
            },
        ];

        function primeFinder(): void {
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue(neighbors);
        }

        test("entries with similarity below the threshold are dropped from the emission", async () => {
            settings = makeSettings({ minSimilarityThreshold: 0.6 });
            (settingsService.get as ReturnType<typeof vi.fn>).mockImplementation(
                () => settings
            );
            primeFinder();

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            await coord.onFileOpen(makeFile("open.md"));

            const latest = coord["noteBottomViewModel$"].value;
            const titles = latest.similarNoteEntries.map((e) => e.title);

            expect(titles).toEqual(["high"]);
        });

        test("default threshold of 0 keeps every entry (backward compat)", async () => {
            primeFinder();

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            await coord.onFileOpen(makeFile("open.md"));

            const latest = coord["noteBottomViewModel$"].value;
            expect(latest.similarNoteEntries.map((e) => e.title)).toEqual([
                "high",
                "mid",
                "low",
            ]);
        });

        test("raising the threshold via settings observable re-emits with the new filter applied", async () => {
            primeFinder();

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            await coord.onFileOpen(makeFile("open.md"));
            expect(
                coord["noteBottomViewModel$"].value.similarNoteEntries
            ).toHaveLength(3);

            // Capture subsequent emissions.
            const seen: number[] = [];
            const sub = coord
                .getNoteBottomViewModelObservable()
                .subscribe((m) => seen.push(m.similarNoteEntries.length));
            seen.length = 0;

            // User raises the threshold in settings.
            settings = makeSettings({ minSimilarityThreshold: 0.5 });
            settingsChange$.next({ minSimilarityThreshold: 0.5 });

            // Let any pending promises resolve (emitNoteBottomViewModel is async).
            await new Promise((resolve) => setTimeout(resolve, 0));

            sub.unsubscribe();

            expect(seen.at(-1)).toBe(2); // high + mid pass; low is dropped
        });
    });

    describe("#51: unchanged indexable text", () => {
        test("refreshes cached linked state without repeating similarity search", async () => {
            const activeFile = makeFile("open.md", 1);
            const updatedFile = makeFile("open.md", 2);
            (vault.getFileByPath as ReturnType<typeof vi.fn>)
                .mockImplementation((path: string) =>
                    path === "open.md" ? updatedFile : makeFile(path)
                );
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue([
                {
                    title: "Linked",
                    path: "linked.md",
                    similarity: 0.9,
                    similarChunk: "related",
                    sourceChunk: "source",
                    isLinked: false,
                },
            ]);

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );
            await coord.onFileOpen(activeFile);

            (noteRepository.getLinkedPaths as ReturnType<typeof vi.fn>)
                .mockResolvedValue(["linked.md"]);

            await expect(
                coord.refreshCachedNoteMetadataFromPath("open.md")
            ).resolves.toBe(true);

            expect(similarNoteFinder.findSimilarNotes).toHaveBeenCalledOnce();
            // Metadata refresh must not read note content — links come from
            // the metadata cache alone.
            expect(noteRepository.findByFile).toHaveBeenCalledOnce(); // initial open only
            expect(
                coord["noteBottomViewModel$"].value.similarNoteEntries[0]
                    .isLinked
            ).toBe(true);
        });

        test("refreshes visible linked state after settings clear the cache", async () => {
            const activeFile = makeFile("open.md", 1);
            const updatedFile = makeFile("open.md", 2);
            (vault.getFileByPath as ReturnType<typeof vi.fn>)
                .mockImplementation((path: string) =>
                    path === "open.md" ? updatedFile : makeFile(path)
                );
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue([
                {
                    title: "Linked",
                    path: "linked.md",
                    similarity: 0.9,
                    similarChunk: "related",
                    sourceChunk: "source",
                    isLinked: false,
                },
            ]);

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );
            await coord.onFileOpen(activeFile);
            settingsChange$.next({ includeFrontmatter: false });

            (noteRepository.getLinkedPaths as ReturnType<typeof vi.fn>)
                .mockResolvedValue(["linked.md"]);

            await expect(
                coord.refreshCachedNoteMetadataFromPath("open.md")
            ).resolves.toBe(true);

            expect(similarNoteFinder.findSimilarNotes).toHaveBeenCalledOnce();
            expect(
                coord["noteBottomViewModel$"].value.similarNoteEntries[0]
                    .isLinked
            ).toBe(true);
        });

        test("does not replace a newly opened note while metadata refresh awaits", async () => {
            const activeFile = makeFile("open.md", 1);
            const updatedFile = makeFile("open.md", 2);
            const nextFile = makeFile("next.md", 3);
            (vault.getFileByPath as ReturnType<typeof vi.fn>)
                .mockImplementation((path: string) =>
                    path === "open.md" ? updatedFile : makeFile(path)
                );
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue([
                {
                    title: "Linked",
                    path: "linked.md",
                    similarity: 0.9,
                    similarChunk: "related",
                    sourceChunk: "source",
                    isLinked: false,
                },
            ]);

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );
            await coord.onFileOpen(activeFile);

            let resolveLinksRead: ((value: string[]) => void) | undefined;
            const linksRead = new Promise<string[]>((resolve) => {
                resolveLinksRead = resolve;
            });
            (noteRepository.getLinkedPaths as ReturnType<typeof vi.fn>)
                .mockImplementation((path: string) =>
                    path === "open.md" ? linksRead : Promise.resolve([])
                );

            const refresh = coord.refreshCachedNoteMetadataFromPath("open.md");
            await coord.onFileOpen(nextFile);
            resolveLinksRead?.(["linked.md"]);
            await refresh;

            expect(
                coord["noteBottomViewModel$"].value.currentFile?.path
            ).toBe("next.md");
        });

        test("stamps the verified mtime, not the live stat, so a concurrent real edit still re-searches", async () => {
            // The note is opened at mtime 1; a hash-verified skip for the
            // change at mtime 1 races with a real edit that bumps the live
            // stat to 2. If the refresh stamped the live stat (2), the
            // pre-edit results would be served as fresh for mtime 2 forever.
            const activeFile = makeFile("open.md", 1);
            const editedFile = makeFile("open.md", 2);
            (vault.getFileByPath as ReturnType<typeof vi.fn>)
                .mockImplementation((path: string) =>
                    path === "open.md" ? editedFile : makeFile(path)
                );
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue([
                {
                    path: "neighbor.md",
                    title: "neighbor",
                    similarity: 0.9,
                    similarChunk: "chunk",
                    sourceChunk: "source",
                    isLinked: false,
                },
            ]);

            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );
            await coord.onFileOpen(activeFile); // caches results at mtime 1

            // Hash-skip refresh for the change observed at mtime 1, while the
            // live stat already advanced to 2.
            await coord.refreshCachedNoteMetadataFromPath("open.md", 1);

            // Viewing the edited file (stat mtime 2) must miss the cache and
            // re-run the similarity search.
            await coord.getSimilarNotes(editedFile);
            expect(similarNoteFinder.findSimilarNotes).toHaveBeenCalledTimes(2);
        });
    });

    describe("sim1: regex exclusion applies to the ad-hoc query embedding", () => {
        test("while a pattern is being changed, the search uses the patterns the index uses", async () => {
            settings = makeSettings({ excludeRegexPatterns: ["^sec"] });
            vi.mocked(noteRepository.findByFile).mockResolvedValue({
                path: "open.md", title: "open", content: "secret: x\nkeep\ndraft y", links: [],
            });
            const coord = new SimilarNoteCoordinator(vault, noteRepository, similarNoteFinder, settingsService);
            coord.watchPendingIndexCount(new BehaviorSubject(0), () => 0, () => [["^secret:.*$"], ["^sec", "^draft.*$"]]);
            await coord.onFileOpen(makeFile("open.md"));
            expect(vi.mocked(similarNoteFinder.findSimilarNotesWithStatus).mock.calls[0][0].content).toBe("\nkeep\n");
        });

        test("content removed by excludeRegexPatterns never reaches the finder", async () => {
            settings = makeSettings({ excludeRegexPatterns: ["^secret:.*$"] });
            (noteRepository.findByFile as ReturnType<typeof vi.fn>).mockResolvedValue({
                path: "open.md",
                title: "open",
                content: "visible line\nsecret: hunter2\n",
                links: ["a.md"],
            });
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService
            );

            await coord.getSimilarNotes(makeFile("open.md"));

            const finder = similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>;
            expect(finder).toHaveBeenCalledTimes(1);
            const passed = finder.mock.calls[0][0];
            expect(passed.content).toContain("visible line");
            expect(passed.content).not.toContain("hunter2");
            expect(passed.path).toBe("open.md");
            expect(passed.links).toEqual(["a.md"]);
        });
    });

    describe("excluded notes are not sent to a cloud provider on open", () => {
        const cases: Array<[SimilarNotesSettings["modelProvider"], boolean]> = [
            ["openai", false],
            ["gemini", false],
            ["builtin", true],
            ["ollama", true],
        ];
        test.each(cases)("provider %s → allowAdHocEmbedding %s", async (provider, allowed) => {
            settings = makeSettings({ modelProvider: provider });
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService,
                (path) => path.startsWith("Private/")
            );
            await coord.getSimilarNotes(makeFile("Private/diary.md"));
            const finder = similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>;
            expect(finder.mock.calls[0][2]).toEqual({ allowAdHocEmbedding: allowed });
        });

        test("included notes keep ad-hoc embedding with a cloud provider", async () => {
            settings = makeSettings({ modelProvider: "openai" });
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService,
                (path) => path.startsWith("Private/")
            );
            await coord.getSimilarNotes(makeFile("Notes/open.md"));
            const finder = similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>;
            expect(finder.mock.calls[0][2]).toEqual({ allowAdHocEmbedding: true });
        });
    });

    describe("sim6: results cache respects exclusion added after caching", () => {
        test("a target excluded after caching disappears without the source mtime changing", async () => {
            let excluded = false;
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockResolvedValue([
                {
                    path: "Private/secret.md",
                    title: "secret",
                    similarity: 0.9,
                    similarChunk: "chunk",
                    sourceChunk: "source",
                    isLinked: false,
                },
                {
                    path: "other.md",
                    title: "other",
                    similarity: 0.8,
                    similarChunk: "chunk",
                    sourceChunk: "source",
                    isLinked: false,
                },
            ]);
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService,
                (path) => excluded && path.startsWith("Private/")
            );
            const publicFile = makeFile("public.md", 1);
            const before = await coord.getSimilarNotes(publicFile);
            expect(before.map((e) => e.file.path)).toEqual([
                "Private/secret.md",
                "other.md",
            ]);

            excluded = true; // excludeFolderPatterns = Private/** applied
            const after = await coord.getSimilarNotes(publicFile);
            expect(after.map((e) => e.file.path)).toEqual(["other.md"]);
        });

        test("a source excluded after caching with a cloud provider shows an empty panel", async () => {
            settings = makeSettings({ modelProvider: "openai" });
            let excluded = false;
            (
                similarNoteFinder.findSimilarNotes as ReturnType<typeof vi.fn>
            ).mockImplementation(
                async (_note: unknown, _n: number, opts?: { allowAdHocEmbedding?: boolean }) =>
                    opts?.allowAdHocEmbedding === false
                        ? []
                        : [
                            {
                                path: "other.md",
                                title: "other",
                                similarity: 0.8,
                                similarChunk: "chunk",
                                sourceChunk: "source",
                                isLinked: false,
                            },
                        ]
            );
            const coord = new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService,
                (path) => excluded && path.startsWith("Private/")
            );
            const diary = makeFile("Private/diary.md", 1);
            expect(await coord.getSimilarNotes(diary)).toHaveLength(1);

            excluded = true;
            expect(await coord.getSimilarNotes(diary)).toEqual([]);
        });
    });

    describe("empty panel reasons (panel-empty-states spec)", () => {
        const neighbor = (similarity: number) => ({
            path: "neighbor.md",
            title: "neighbor",
            similarity,
            similarChunk: "chunk",
            sourceChunk: "source",
            isLinked: false,
        });
        const withStatus = (status: string, notes: unknown[] = []) =>
            (
                similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>
            ).mockResolvedValue({ notes, status });
        const reasonAfterOpen = async (
            coord: SimilarNoteCoordinator,
            path = "open.md"
        ) => {
            await coord.onFileOpen(makeFile(path));
            const view = await firstValueFrom(
                coord.getNoteBottomViewModelObservable()
            );
            return view.emptyReason;
        };
        const make = (isExcluded?: (p: string) => boolean) =>
            new SimilarNoteCoordinator(
                vault,
                noteRepository,
                similarNoteFinder,
                settingsService,
                isExcluded
            );

        test("(a) a note with no text says to write a few lines", async () => {
            withStatus("empty-content");
            expect(await reasonAfterOpen(make())).toEqual({ kind: "unwritten" });
        });

        test("(b) an excluded note with a cloud provider names the provider", async () => {
            settings = makeSettings({ modelProvider: "gemini" });
            withStatus("ad-hoc-disallowed");
            expect(await reasonAfterOpen(make(() => true))).toEqual({
                kind: "excluded-cloud",
                provider: "Gemini",
            });
        });

        test("(c) a failed embedding is reported and not cached", async () => {
            withStatus("embedding-failed");
            const coord = make();
            expect(await reasonAfterOpen(coord)).toEqual({
                kind: "embedding-failed",
            });
            withStatus("ok", [neighbor(0.9)]);
            expect(await reasonAfterOpen(coord)).toBeUndefined();
        });

        test("(c) a note the provider refused for a limit says whose limit, and is searched again on reopen", async () => {
            settings = makeSettings({ modelProvider: "openai", openaiUrl: "http://localhost:1234/v1" });
            vi.mocked(similarNoteFinder.findSimilarNotesWithStatus).mockResolvedValue({
                notes: [],
                status: "embedding-failed",
                error: new Error("Failed to generate embeddings: 429. {}"),
            });
            const coord = make();
            expect(await reasonAfterOpen(coord)).toEqual({
                kind: "limit-reached", limit: "usage", server: null, scope: "note",
            });
            withStatus("ok", [neighbor(0.9)]);
            expect(await reasonAfterOpen(coord)).toBeUndefined();
        });

        test.each(["finder", "note-read"])("search failure: a %s error shows the failure line and reopening searches again", async (source) => {
            const coord = make();
            withStatus("ok", [neighbor(0.9)]);
            await coord.onFileOpen(makeFile("previous.md"));
            const failure = new Error("search unavailable");
            if (source === "finder") {
                vi.mocked(similarNoteFinder.findSimilarNotesWithStatus).mockRejectedValueOnce(failure);
            } else {
                vi.mocked(noteRepository.findByFile).mockRejectedValueOnce(failure);
            }
            await expect(coord.onFileOpen(makeFile("open.md"))).resolves.toBeUndefined();
            expect(await firstValueFrom(coord.getNoteBottomViewModelObservable())).toMatchObject({
                currentFile: { path: "open.md" },
                similarNoteEntries: [],
                emptyReason: { kind: "search-failed" },
            });
            await coord.onFileOpen(makeFile("open.md"));
            expect(await firstValueFrom(coord.getNoteBottomViewModelObservable())).toMatchObject({
                similarNoteEntries: [expect.anything()],
                emptyReason: undefined,
            });
        });

        test("search failure: a refresh after indexing posts the failure line instead of throwing", async () => {
            const coord = make();
            vi.mocked(similarNoteFinder.findSimilarNotesWithStatus).mockRejectedValueOnce(new Error("search unavailable"));
            await expect(coord.emitNoteBottomViewModelFromPath("open.md")).resolves.toBeUndefined();
            expect(await firstValueFrom(coord.getNoteBottomViewModelObservable())).toMatchObject({
                currentFile: { path: "open.md" },
                similarNoteEntries: [],
                emptyReason: { kind: "search-failed" },
            });
        });

        test("search failure: a failed re-search for the current note does not cover another note", async () => {
            const coord = make();
            withStatus("ok", [neighbor(0.9)]);
            await coord.onFileOpen(makeFile("current.md"));
            vi.mocked(similarNoteFinder.findSimilarNotesWithStatus).mockRejectedValueOnce(new Error("search unavailable"));
            await expect(coord.emitNoteBottomViewModel(makeFile("old.md"), { onlyIfStillCurrent: true })).resolves.toBeUndefined();
            expect(await firstValueFrom(coord.getNoteBottomViewModelObservable())).toMatchObject({
                currentFile: { path: "current.md" },
                similarNoteEntries: [expect.anything()],
                emptyReason: undefined,
            });
        });

        test("(d) results hidden by the threshold say so with the value", async () => {
            settings = makeSettings({ minSimilarityThreshold: 0.5 });
            withStatus("ok", [neighbor(0.3)]);
            expect(await reasonAfterOpen(make())).toEqual({
                kind: "below-threshold",
                threshold: 0.5,
            });
        });

        test("(e) no results while notes are queued shows the live count, then searches again", async () => {
            const pending$ = new BehaviorSubject(1240);
            const coord = make();
            coord.watchPendingIndexCount(pending$);
            withStatus("ok", []);
            expect(await reasonAfterOpen(coord)).toEqual({
                kind: "indexing",
                remaining: 1240,
            });

            pending$.next(7);
            let view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
            expect(view.emptyReason).toEqual({ kind: "indexing", remaining: 7 });

            withStatus("ok", [neighbor(0.9)]);
            pending$.next(0);
            await vi.waitFor(async () => {
                view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
                expect(view.similarNoteEntries).toHaveLength(1);
            });
            expect(view.emptyReason).toBeUndefined();
        });

        describe("sim7: results fill in while the vault is still indexing", () => {
            beforeEach(() => {
                vi.useFakeTimers({ toFake: ["Date"] });
                vi.setSystemTime(new Date(2026, 10, 19, 12, 0, 0));
            });
            afterEach(() => {
                vi.useRealTimers();
            });

            test("searches again (throttled) as the count drops, before it reaches zero", async () => {
                const finder =
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>;
                const pending$ = new BehaviorSubject(1240);
                const coord = make();
                coord.watchPendingIndexCount(pending$);
                withStatus("ok", []);
                expect(await reasonAfterOpen(coord)).toEqual({
                    kind: "indexing",
                    remaining: 1240,
                });
                const callsAfterOpen = finder.mock.calls.length;

                // Indexed neighbours now exist; the queue drains one note
                // every 100 ms.
                withStatus("ok", [neighbor(0.9)]);
                pending$.next(1239);
                // Within the interval: count updates, no new search yet.
                expect(finder.mock.calls.length).toBe(callsAfterOpen);

                for (let count = 1238; count >= 600; count--) {
                    vi.advanceTimersByTime(100);
                    pending$.next(count);
                    await Promise.resolve();
                }
                await vi.waitFor(async () => {
                    const view = await firstValueFrom(
                        coord.getNoteBottomViewModelObservable()
                    );
                    expect(view.similarNoteEntries).toHaveLength(1);
                    expect(view.emptyReason).toBeUndefined();
                });
                // 64 s of indexing: one search per 10 s at most, and none
                // once results show (the panel left the indexing state).
                expect(finder.mock.calls.length - callsAfterOpen).toBeLessThanOrEqual(7);
                expect(finder.mock.calls.length - callsAfterOpen).toBe(1);
            });
        });

        test("sim8: a plain empty panel switches to the indexing line when notes get queued", async () => {
            const pending$ = new BehaviorSubject(0);
            const coord = make();
            coord.watchPendingIndexCount(pending$);
            withStatus("ok", []);
            expect(await reasonAfterOpen(coord)).toEqual({ kind: "none" });

            pending$.next(1240);
            let view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
            expect(view.emptyReason).toEqual({ kind: "indexing", remaining: 1240 });

            withStatus("ok", [neighbor(0.9)]);
            pending$.next(0);
            await vi.waitFor(async () => {
                view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
                expect(view.similarNoteEntries).toHaveLength(1);
            });
        });

        test("IR3: only the open note queued keeps the plain line, another note queued switches", async () => {
            const pending$ = new BehaviorSubject(0);
            const queued = new Map<string, number>();
            const coord = make();
            coord.watchPendingIndexCount(pending$, (p) => queued.get(p) ?? 0);
            withStatus("ok", []);
            expect(await reasonAfterOpen(coord)).toEqual({ kind: "none" });

            // Typing in the open note queues it (count 0 to 1): its own
            // indexing never fills its own panel, so the line stays.
            queued.set("open.md", 1);
            pending$.next(1);
            let view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
            expect(view.emptyReason).toEqual({ kind: "none" });
            // Reopening while only the open note is queued: still plain.
            expect(await reasonAfterOpen(coord)).toEqual({ kind: "none" });

            // Another note gets queued (sync, another pane): switch.
            queued.set("other.md", 1);
            pending$.next(2);
            view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
            expect(view.emptyReason).toEqual({ kind: "indexing", remaining: 2 });

            // The other note is indexed, only the open note is left: search
            // again and fall back to the plain line.
            queued.delete("other.md");
            pending$.next(1);
            await vi.waitFor(async () => {
                view = await firstValueFrom(coord.getNoteBottomViewModelObservable());
                expect(view.emptyReason).toEqual({ kind: "none" });
            });
        });

        test("results during indexing show normally (no indexing line)", async () => {
            const pending$ = new BehaviorSubject(50);
            const coord = make();
            coord.watchPendingIndexCount(pending$);
            withStatus("ok", [neighbor(0.9)]);
            expect(await reasonAfterOpen(coord)).toBeUndefined();
        });

        describe("NGX4: results found while other notes were queued are searched once more at zero", () => {
            const five = [0.9, 0.85, 0.8, 0.75, 0.7].map((s, i) => ({
                ...neighbor(s),
                path: `n${i}.md`,
                title: `n${i}`,
            }));
            const shownCount = async (coord: SimilarNoteCoordinator) =>
                (await firstValueFrom(coord.getNoteBottomViewModelObservable()))
                    .similarNoteEntries.length;

            test("a partial list fills in when the queue reaches zero", async () => {
                const pending$ = new BehaviorSubject(29);
                const coord = make();
                coord.watchPendingIndexCount(pending$);
                withStatus("ok", [neighbor(0.9)]);
                expect(await reasonAfterOpen(coord)).toBeUndefined();
                expect(await shownCount(coord)).toBe(1);

                withStatus("ok", five);
                pending$.next(3);
                // Still indexing: the shown results are left alone.
                expect(await shownCount(coord)).toBe(1);
                pending$.next(0);
                await vi.waitFor(async () => {
                    expect(await shownCount(coord)).toBe(5);
                });
            });

            test("the partial list is not kept for a later reopen", async () => {
                const pending$ = new BehaviorSubject(29);
                const coord = make();
                coord.watchPendingIndexCount(pending$);
                withStatus("ok", [neighbor(0.9)]);
                await coord.onFileOpen(makeFile("open.md"));
                // The user moves to another note before indexing ends.
                await coord.onFileOpen(makeFile("elsewhere.md"));
                withStatus("ok", five);
                pending$.next(0);
                const shownForOpen: number[] = [];
                const sub = coord
                    .getNoteBottomViewModelObservable()
                    .subscribe((v) => {
                        if (v.currentFile?.path === "open.md") {
                            shownForOpen.push(v.similarNoteEntries.length);
                        }
                    });
                await coord.onFileOpen(makeFile("open.md"));
                sub.unsubscribe();
                // Never flashes the old one-row list first.
                expect(shownForOpen).toEqual([5]);
            });

            test("a search still running when the queue empties searches once more", async () => {
                const finder =
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>;
                const pending$ = new BehaviorSubject(29);
                const coord = make();
                coord.watchPendingIndexCount(pending$);
                let release: () => void = () => {};
                finder.mockImplementationOnce(
                    () =>
                        new Promise((resolve) => {
                            release = () =>
                                resolve({ notes: [neighbor(0.9)], status: "ok" });
                        })
                );
                const opening = coord.onFileOpen(makeFile("open.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalled());
                pending$.next(0);
                withStatus("ok", five);
                release();
                await opening;
                await vi.waitFor(async () => {
                    expect(await shownCount(coord)).toBe(5);
                });
            });

            test("results found with nothing else queued are not searched again", async () => {
                const finder =
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>;
                const pending$ = new BehaviorSubject(0);
                const queued = new Map<string, number>();
                const coord = make();
                coord.watchPendingIndexCount(pending$, (p) => queued.get(p) ?? 0);
                withStatus("ok", [neighbor(0.9)]);
                await coord.onFileOpen(makeFile("open.md"));
                const calls = finder.mock.calls.length;
                // Editing the open note queues only itself.
                queued.set("open.md", 1);
                pending$.next(1);
                queued.delete("open.md");
                pending$.next(0);
                await Promise.resolve();
                expect(finder.mock.calls.length).toBe(calls);
            });
        });

        test("nothing found after indexing keeps the plain line", async () => {
            withStatus("ok", []);
            expect(await reasonAfterOpen(make())).toEqual({ kind: "none" });
        });

        describe("while the model is downloading or loading", () => {
            beforeEach(() => {
                vi.useFakeTimers();
            });
            afterEach(() => {
                vi.useRealTimers();
            });
            // Past the grace period that keeps a model read from disk from
            // being called a download.
            const pastGrace = () => vi.advanceTimersByTime(DOWNLOAD_GRACE_MS);

            const currentReason = async (coord: SimilarNoteCoordinator) =>
                (await firstValueFrom(coord.getNoteBottomViewModelObservable()))
                    .emptyReason;
            const finderCalls = () =>
                (
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>
                ).mock.calls.length;

            test("control: without a model load in progress, a failing embedding shows the failure line", async () => {
                withStatus("embedding-failed");
                expect(await reasonAfterOpen(make())).toEqual({
                    kind: "embedding-failed",
                });
            });

            test("the panel open at startup follows the download percent", async () => {
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                gate.begin();
                expect(await currentReason(coord)).toEqual({ kind: "loading" });
                progress$.next(45.7);
                expect(await currentReason(coord)).toEqual({ kind: "loading" });
                pastGrace();
                expect(await currentReason(coord)).toEqual({
                    kind: "downloading",
                    percent: 45.7,
                });
                expect(emptyStateText(await currentReason(coord))).toBe(
                    "Downloading the model: 45%. Similar notes will appear when it's ready."
                );
            });

            test("a note opened during the download is not searched and shows the download line", async () => {
                withStatus("embedding-failed");
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                gate.begin();
                progress$.next(12);
                pastGrace();
                expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                    kind: "downloading",
                    percent: 12,
                });
                expect(finderCalls()).toBe(0);
                progress$.next(80);
                const view = await firstValueFrom(
                    coord.getNoteBottomViewModelObservable()
                );
                expect(view.currentFile?.path).toBe("other.md");
                expect(view.emptyReason).toEqual({
                    kind: "downloading",
                    percent: 80,
                });
            });

            test("between the end of the download and the model being ready the line is the looking line", async () => {
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                gate.begin();
                progress$.next(99);
                pastGrace();
                progress$.next(100);
                expect(await reasonAfterOpen(coord)).toEqual({ kind: "loading" });
                expect(finderCalls()).toBe(0);
            });

            test("a note opened before any progress is reported waits on the looking line", async () => {
                withStatus("embedding-failed");
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.begin();
                expect(await reasonAfterOpen(coord)).toEqual({ kind: "loading" });
                expect(finderCalls()).toBe(0);
            });

            test("a model read from disk (0 to 100 within the grace period) never shows the download line", async () => {
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                gate.begin();
                const seen: (string | undefined)[] = [];
                coord
                    .getNoteBottomViewModelObservable()
                    .subscribe((view) => seen.push(view.emptyReason?.kind));
                await coord.onFileOpen(makeFile("open.md"));
                for (const percent of [0, 20, 60, 99, 100]) {
                    progress$.next(percent);
                    vi.advanceTimersByTime(60);
                }
                pastGrace();
                gate.end();
                expect(seen).not.toContain("downloading");
                // The grace timer of a finished load does not fire into the next state.
                pastGrace();
                expect(seen).not.toContain("downloading");
            });

            test("the status bar's percent is below 100 only while the panel says downloading", () => {
                const progress$ = new Subject<number>();
                const gate = new ModelLoadGate(make());
                gate.watch(progress$);
                const shown: number[] = [];
                gate.getShownDownloadProgress$().subscribe((p) => shown.push(p));
                // A model read from disk: nothing below 100 is shown.
                gate.begin();
                for (const percent of [0, 50, 100]) {
                    progress$.next(percent);
                }
                gate.end();
                expect(shown.every((p) => p === 100)).toBe(true);
                // A real download: the percent shows after the grace period.
                shown.length = 0;
                gate.begin();
                progress$.next(10);
                expect(shown.every((p) => p === 100)).toBe(true);
                pastGrace();
                expect(shown[shown.length - 1]).toBe(10);
                progress$.next(42.5);
                expect(shown[shown.length - 1]).toBe(42.5);
                gate.end();
                expect(shown[shown.length - 1]).toBe(100);
            });

            test("when the model is ready the note opened meanwhile is searched", async () => {
                withStatus("ok", [neighbor(0.9)]);
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                gate.begin();
                progress$.next(30);
                await coord.onFileOpen(makeFile("open.md"));
                gate.end();
                await vi.waitFor(async () => {
                    const view = await firstValueFrom(
                        coord.getNoteBottomViewModelObservable()
                    );
                    expect(view.similarNoteEntries).toHaveLength(1);
                    expect(view.emptyReason).toBeUndefined();
                });
            });

            // After a failed load the plugin does not open the index, so a
            // search throws (the index worker is not initialized) instead of
            // returning "embedding-failed". The finder below throws the way
            // the running app does.
            const searchThrows = () =>
                (
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>
                ).mockRejectedValue(new Error("OramaWorker not initialized"));

            test("when the load fails the note opened meanwhile gets the failure line", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.end({ failed: "load" });
                await vi.waitFor(async () => {
                    expect(await currentReason(coord)).toEqual({
                        kind: "model-load-failed",
                    });
                });
                expect(finderCalls()).toBe(0);
            });

            test("a note opened after a failed load gets the failure line without a search", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.end({ failed: "load" });
                expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                    kind: "model-load-failed",
                });
                expect(finderCalls()).toBe(0);
            });

            const offline = () => new TypeError("Failed to fetch");
            // iOS/iPadOS (WebKit) words the same fetch failure "Load failed";
            // it reaches the plugin from the model worker as a plain Error
            // that keeps the message and name.
            const webkitOffline = () =>
                Object.assign(new Error("Load failed"), { name: "TypeError" });
            const missingModel = () =>
                new Error('Unauthorized access to file: "https://huggingface.co/no-such/model/resolve/main/config.json".');

            test("a built-in model that fails to download shows the connection line for every note", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.fail(offline(), "builtin", vi.fn());
                await vi.waitFor(async () => {
                    expect(await currentReason(coord)).toEqual({
                        kind: "model-download-failed",
                    });
                });
                expect(emptyStateText(await currentReason(coord))).toBe(
                    "Couldn't download the model. Check your connection, then reopen the note."
                );
                expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                    kind: "model-download-failed",
                });
                expect(finderCalls()).toBe(0);
            });

            test("any other failed load shows the settings line and opening a note does not retry", async () => {
                for (const [error, provider] of [
                    [missingModel(), "builtin"],
                    // A cloud or Ollama provider is not downloaded.
                    [offline(), "ollama"],
                ] as const) {
                    searchThrows();
                    const coord = make();
                    const gate = new ModelLoadGate(coord);
                    const retry = vi.fn(async () => gate.begin());
                    gate.begin();
                    gate.fail(error, provider, retry);
                    gate.noteOpened();
                    expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                        kind: "model-load-failed",
                    });
                    expect(emptyStateText({ kind: "model-load-failed" })).toBe(
                        "Couldn't load the model. Check the model in Settings."
                    );
                    expect(retry).not.toHaveBeenCalled();
                }
            });

            test("a load stopped for a missing API key asks for the key for every note, without a search or a retry", async () => {
                for (const provider of ["OpenAI", "Gemini"] as const) {
                    searchThrows();
                    const coord = make();
                    const gate = new ModelLoadGate(coord);
                    const retry = vi.fn(async () => gate.begin());
                    gate.begin();
                    await coord.onFileOpen(makeFile("open.md"));
                    gate.fail(new MissingApiKeyError(provider), provider.toLowerCase(), retry);
                    await vi.waitFor(async () => {
                        expect(await currentReason(coord)).toEqual({
                            kind: "needs-api-key",
                            provider,
                        });
                    });
                    gate.noteOpened();
                    expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                        kind: "needs-api-key",
                        provider,
                    });
                    expect(finderCalls()).toBe(0);
                    expect(retry).not.toHaveBeenCalled();
                    // Applying the key in Settings starts the next load.
                    gate.begin();
                    expect(await currentReason(coord)).toEqual({ kind: "loading" });
                }
            });

            test("a WebKit download failure gets the connection line and reopening a note retries", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                const retry = vi.fn(async () => gate.begin());
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.fail(webkitOffline(), "builtin", retry);
                expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                    kind: "model-download-failed",
                });
                gate.noteOpened();
                expect(retry).toHaveBeenCalledTimes(1);
                expect(finderCalls()).toBe(0);
            });

            // A cloud or Ollama load that reached no server (the laptop
            // opened before the Wi-Fi joined, Ollama not started yet): the
            // line names what to check, and opening a note loads again.
            test.each([
                [
                    "OpenAI's own address, no internet",
                    "openai",
                    () =>
                        withUnreachableAdvice(new Error("net::ERR_NAME_NOT_RESOLVED"), {
                            text: "x",
                            check: "internet",
                        }),
                    "internet",
                ],
                [
                    "an OpenAI-compatible server at a typed address",
                    "openai",
                    () =>
                        withUnreachableAdvice(new Error("net::ERR_ADDRESS_UNREACHABLE"), {
                            text: "x",
                            check: "server",
                        }),
                    "server",
                ],
                [
                    "Gemini, no network",
                    "gemini",
                    () => new Error("net::ERR_INTERNET_DISCONNECTED"),
                    "internet",
                ],
                [
                    "Ollama not running (the provider's own error)",
                    "ollama",
                    () => new Error("Cannot connect to Ollama server at http://localhost:11434"),
                    "ollama",
                ],
                [
                    "Ollama refusing a later request of the load",
                    "ollama",
                    () => new Error("net::ERR_CONNECTION_REFUSED"),
                    "ollama",
                ],
            ] as const)(
                "a load that reached no server (%s) holds the unreachable line and reopening a note retries",
                async (_name, provider, error, check) => {
                    searchThrows();
                    const coord = make();
                    const gate = new ModelLoadGate(coord);
                    const retry = vi.fn(async () => {
                        gate.begin();
                    });
                    gate.begin();
                    await coord.onFileOpen(makeFile("open.md"));
                    gate.fail(error(), provider, retry);
                    expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                        kind: "model-unreachable",
                        check,
                    });
                    expect(retry).not.toHaveBeenCalled();
                    gate.noteOpened();
                    expect(retry).toHaveBeenCalledTimes(1);
                    expect(await reasonAfterOpen(coord, "third.md")).toEqual({ kind: "loading" });
                    expect(finderCalls()).toBe(0);
                }
            );

            test.each([
                ["openai", () => new Error('Failed to generate embedding: 401. {"error":{}}')],
                ["ollama", () => new Error("Model nope is not available on Ollama server")],
                // The built-in model has no server of ours to reach.
                ["builtin", () => new Error("net::ERR_NAME_NOT_RESOLVED")],
            ] as const)(
                "a %s load that failed for another reason is not retried on note open",
                async (provider, error) => {
                    searchThrows();
                    const coord = make();
                    const gate = new ModelLoadGate(coord);
                    const retry = vi.fn(async () => {
                        gate.begin();
                    });
                    gate.begin();
                    await coord.onFileOpen(makeFile("open.md"));
                    gate.fail(error(), provider, retry);
                    gate.noteOpened();
                    expect(await reasonAfterOpen(coord, "other.md")).toEqual({
                        kind: "model-load-failed",
                    });
                    expect(retry).not.toHaveBeenCalled();
                }
            );

            test("reopening a note after a download failure starts the load again and shows its result", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                // The plugin's retry begins a new load synchronously.
                const retry = vi.fn(async () => gate.begin());
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.fail(offline(), "builtin", retry);
                // What the plugin does on file-open: gate first, then the panel.
                gate.noteOpened();
                expect(await reasonAfterOpen(coord, "open.md")).toEqual({ kind: "loading" });
                expect(retry).toHaveBeenCalledTimes(1);
                expect(finderCalls()).toBe(0);
                // Another open while the retry is loading does not start a second load.
                gate.noteOpened();
                await reasonAfterOpen(coord, "other.md");
                expect(retry).toHaveBeenCalledTimes(1);
                withStatus("ok", [neighbor(0.9)]);
                gate.end();
                await vi.waitFor(async () => {
                    const view = await firstValueFrom(
                        coord.getNoteBottomViewModelObservable()
                    );
                    expect(view.currentFile?.path).toBe("other.md");
                    expect(view.similarNoteEntries).toHaveLength(1);
                    expect(view.emptyReason).toBeUndefined();
                });
            });

            test("the next load after a failed one searches the note on screen again", async () => {
                searchThrows();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.begin();
                await coord.onFileOpen(makeFile("open.md"));
                gate.end({ failed: "load" });
                await vi.waitFor(async () => {
                    expect(await currentReason(coord)).toEqual({
                        kind: "model-load-failed",
                    });
                });
                // The user corrects the model in Settings.
                withStatus("ok", [neighbor(0.9)]);
                gate.begin();
                expect(await currentReason(coord)).toEqual({ kind: "loading" });
                gate.end();
                await vi.waitFor(async () => {
                    const view = await firstValueFrom(
                        coord.getNoteBottomViewModelObservable()
                    );
                    expect(view.similarNoteEntries).toHaveLength(1);
                    expect(view.emptyReason).toBeUndefined();
                });
            });

            test("progress reported outside a model load does not touch the panel", async () => {
                withStatus("ok", []);
                const progress$ = new Subject<number>();
                const coord = make();
                new ModelLoadGate(coord).watch(progress$);
                progress$.next(10);
                expect(await currentReason(coord)).toEqual({ kind: "loading" });
                expect(await reasonAfterOpen(coord)).toEqual({ kind: "none" });
                expect(finderCalls()).toBe(1);
            });

            test("results already on screen stay when a later model load starts", async () => {
                withStatus("ok", [neighbor(0.9)]);
                const progress$ = new Subject<number>();
                const coord = make();
                const gate = new ModelLoadGate(coord);
                gate.watch(progress$);
                await coord.onFileOpen(makeFile("open.md"));
                gate.begin();
                progress$.next(50);
                const view = await firstValueFrom(
                    coord.getNoteBottomViewModelObservable()
                );
                expect(view.similarNoteEntries).toHaveLength(1);
                expect(view.emptyReason).toBeUndefined();
            });
        });

        describe("a slow search for a note the user already left", () => {
            // The first note is not indexed yet, so its search embeds it on
            // the fly and finishes after the next note's search.
            const slowFirstSearch = (notes: unknown[]) => {
                const finder =
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>;
                let release: () => void = () => {};
                finder.mockImplementationOnce(
                    () =>
                        new Promise((resolve) => {
                            release = () => resolve({ notes, status: "ok" });
                        })
                );
                return { finder, release: () => release() };
            };
            const currentView = (coord: SimilarNoteCoordinator) =>
                firstValueFrom(coord.getNoteBottomViewModelObservable());

            test("does not put its results over the note opened after it", async () => {
                const coord = make();
                const { finder, release } = slowFirstSearch([neighbor(0.9)]);
                const openingA = coord.onFileOpen(makeFile("a.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalledTimes(1));
                withStatus("ok", []);
                await coord.onFileOpen(makeFile("b.md"));
                release();
                await openingA;
                const view = await currentView(coord);
                expect(view.currentFile?.path).toBe("b.md");
                expect(view.similarNoteEntries).toEqual([]);
                expect(view.emptyReason).toEqual({ kind: "none" });
            });

            test("keeps the indexing line of the note opened after it", async () => {
                const pending$ = new BehaviorSubject(29);
                const coord = make();
                coord.watchPendingIndexCount(pending$);
                const { finder, release } = slowFirstSearch([neighbor(0.9)]);
                const openingA = coord.onFileOpen(makeFile("a.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalledTimes(1));
                withStatus("ok", []);
                await coord.onFileOpen(makeFile("b.md"));
                release();
                await openingA;
                const view = await currentView(coord);
                expect(view.currentFile?.path).toBe("b.md");
                expect(view.emptyReason).toEqual({
                    kind: "indexing",
                    remaining: 29,
                });
            });

            test("does not fill a panel cleared by leaving markdown", async () => {
                const coord = make();
                const { finder, release } = slowFirstSearch([neighbor(0.9)]);
                const openingA = coord.onFileOpen(makeFile("a.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalledTimes(1));
                await coord.onFileOpen(null);
                release();
                await openingA;
                const view = await currentView(coord);
                expect(view.currentFile).toBeNull();
                expect(view.emptyReason).toEqual({ kind: "no-note" });
            });

            test("does not put its failure over the note opened after it", async () => {
                const coord = make();
                const finder =
                    similarNoteFinder.findSimilarNotesWithStatus as ReturnType<typeof vi.fn>;
                let fail: () => void = () => {};
                finder.mockImplementationOnce(
                    () =>
                        new Promise((_resolve, reject) => {
                            fail = () => reject(new Error("store closed"));
                        })
                );
                const openingA = coord.onFileOpen(makeFile("a.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalledTimes(1));
                withStatus("ok", [neighbor(0.9)]);
                await coord.onFileOpen(makeFile("b.md"));
                fail();
                await openingA;
                const view = await currentView(coord);
                expect(view.currentFile?.path).toBe("b.md");
                expect(view.similarNoteEntries).toHaveLength(1);
                expect(view.emptyReason).toBeUndefined();
            });

            test("still caches its results for when the user comes back", async () => {
                const coord = make();
                const { finder, release } = slowFirstSearch([neighbor(0.9)]);
                const openingA = coord.onFileOpen(makeFile("a.md"));
                await vi.waitFor(() => expect(finder).toHaveBeenCalledTimes(1));
                withStatus("ok", []);
                await coord.onFileOpen(makeFile("b.md"));
                release();
                await openingA;
                const calls = finder.mock.calls.length;
                await coord.onFileOpen(makeFile("a.md"));
                expect(finder.mock.calls.length).toBe(calls);
                const view = await currentView(coord);
                expect(view.currentFile?.path).toBe("a.md");
                expect(view.similarNoteEntries).toHaveLength(1);
            });
        });
    });
});
