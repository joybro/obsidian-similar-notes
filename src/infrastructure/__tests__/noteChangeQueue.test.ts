import type { SettingsService } from "@/application/SettingsService";
import type { ErroredNoteStore } from "@/infrastructure/ErroredNoteStore";
import type { IndexedNoteMTimeStore } from "@/infrastructure/IndexedNoteMTimeStore";
import type { MetadataCache, TFile, Vault } from "obsidian";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NoteChangeQueue } from "../noteChangeQueue";

// Mock TFile class - defined inside vi.mock to make instanceof work
vi.mock("obsidian", () => {
    class MockTFileClass {
        path: string;
        name: string;
        extension: string;
        basename: string;
        stat: { mtime: number; ctime: number; size: number };
        vault: unknown;
        parent: unknown;

        constructor(path: string, mtime: number) {
            this.path = path;
            this.name = path.split('/').pop() || '';
            this.extension = path.split('.').pop() || '';
            this.basename = path.split('/').pop()?.split('.')[0] || '';
            this.stat = { mtime, ctime: mtime, size: 100 };
            this.vault = {};
            this.parent = {};
        }
    }

    return { TFile: MockTFileClass };
});

// Import the mocked TFile to use in tests
import { TFile as MockedTFile } from "obsidian";

// Helper function to create mock TFile objects
const createMockTFile = (path: string, mtime: number): TFile => {
    // MockedTFile constructor signature differs from TFile, but it's intentional for testing
    return new MockedTFile(path, mtime);
};

// Mock Vault with only the methods we need
type MockVault = Pick<
    Vault,
    "getMarkdownFiles" | "read" | "on" | "offref" | "getAbstractFileByPath"
>;

describe("FileChangeQueue", () => {
    let mockVault: MockVault;
    let mockMetadataCache: MetadataCache;
    let mockMTimeStore: IndexedNoteMTimeStore;
    let mockErroredStore: ErroredNoteStore;
    let mockSettingsService: SettingsService;
    let fileChangeQueue: NoteChangeQueue;
    let settingsChanges: Subject<Record<string, unknown>>;

    const testFile1 = createMockTFile("file1.md", 1000);
    const testFile2 = createMockTFile("file2.md", 2000);
    const testFile3 = createMockTFile("file3.md", 3000);
    const nonMarkdownFile = createMockTFile("image.png", 4000);

    beforeEach(() => {
        // Reset mocks
        mockVault = {
            getMarkdownFiles: vi.fn().mockReturnValue([testFile1, testFile2]),
            read: vi.fn().mockImplementation(async (file: TFile) => {
                if (file.path === "file1.md") return "content1";
                if (file.path === "file2.md") return "content2";
                return "";
            }),
            on: vi.fn().mockImplementation((_event, _callback) => {
                // Return a function that can be called to unregister the event
                return () => {
                    // Mock unregister function
                };
            }),
            offref: vi.fn(),
            getAbstractFileByPath: vi.fn(),
        };
        mockMTimeStore = {
            getMTime: vi.fn().mockReturnValue(undefined),
            getIndexableTextHash: vi.fn().mockReturnValue(undefined),
            clearIndexableTextHash: vi.fn().mockResolvedValue(undefined),
            setMetadata: vi.fn(),
            moveMetadata: vi.fn(),
            deleteMTime: vi.fn(),
            getAllPaths: vi.fn().mockReturnValue([]),
        } as unknown as IndexedNoteMTimeStore;
        mockErroredStore = {
            get: vi.fn().mockReturnValue(undefined),
            getAllPaths: vi.fn().mockReturnValue([]),
            getAll: vi.fn().mockReturnValue({}),
            delete: vi.fn().mockResolvedValue(undefined),
            clear: vi.fn().mockResolvedValue(undefined),
            set: vi.fn().mockResolvedValue(undefined),
        } as unknown as ErroredNoteStore;
        mockMetadataCache = {
            getFileCache: vi.fn().mockReturnValue(null),
        } as unknown as MetadataCache;

        settingsChanges = new Subject();
        let ruleTyped = false;
        settingsChanges.subscribe((changed) => { ruleTyped ||= changed.excludeFolderPatterns !== undefined; });
        mockSettingsService = {
            getNewSettingsObservable: () => settingsChanges,
            settleRules: () => {
                const wasTyped = ruleTyped;
                ruleTyped = false;
                return wasTyped;
            },
            get: vi.fn().mockReturnValue({
                excludeFolderPatterns: [],
                excludeFrontmatterRules: [],
                indexingDelaySeconds: 0, // Disable debounce for tests
            }),
        } as unknown as SettingsService;

        // Create a new file change queue
        fileChangeQueue = new NoteChangeQueue(
            mockVault as unknown as Vault,
            mockMetadataCache,
            mockMTimeStore,
            mockSettingsService,
            mockErroredStore
        );
    });

    test("should create a new file change queue", () => {
        expect(fileChangeQueue.getFileChangeCount()).toBe(0);
    });

    describe("errored-aware queueing (indexing-status spec §3, §4.3)", () => {
        test("an errored note with UNCHANGED mtime is not re-queued on initialize", async () => {
            mockMTimeStore.getAllPaths = vi.fn().mockReturnValue([]);
            mockErroredStore.get = vi.fn().mockImplementation((p: string) =>
                p === "file1.md"
                    ? { path: "file1.md", error: "x", attempts: 3, mtime: 1000, lastTriedAt: 0 }
                    : undefined
            );
            mockVault.getMarkdownFiles = vi
                .fn()
                .mockReturnValue([testFile1, testFile2]);

            await fileChangeQueue.initialize();

            const queued = fileChangeQueue.pollFileChanges(100).map((c) => c.path);
            expect(queued).not.toContain("file1.md"); // skipped — no re-crash loop
            expect(queued).toContain("file2.md");
        });

        test("an errored note whose mtime CHANGED (edited offline) is cleared and re-queued", async () => {
            mockMTimeStore.getAllPaths = vi.fn().mockReturnValue([]);
            mockErroredStore.get = vi.fn().mockImplementation((p: string) =>
                p === "file1.md"
                    ? { path: "file1.md", error: "x", attempts: 3, mtime: 999, lastTriedAt: 0 }
                    : undefined
            );
            mockVault.getMarkdownFiles = vi.fn().mockReturnValue([testFile1]); // current mtime 1000 != 999

            await fileChangeQueue.initialize();

            expect(mockErroredStore.delete).toHaveBeenCalledWith("file1.md");
            const queued = fileChangeQueue.pollFileChanges(100).map((c) => c.path);
            expect(queued).toContain("file1.md");
        });

        test("retryErrored clears the store and enqueues exactly the errored paths", async () => {
            mockErroredStore.getAllPaths = vi.fn().mockReturnValue(["file1.md"]);
            mockVault.getAbstractFileByPath = vi.fn().mockReturnValue(testFile1);

            await fileChangeQueue.retryErrored();

            const queued = fileChangeQueue.pollFileChanges(100);
            expect(queued.map((c) => c.path)).toEqual(["file1.md"]);
            expect(queued[0].attempts ?? 0).toBe(0); // fresh attempt budget
            expect(queued[0].forceReindex).toBe(true);
            expect(mockErroredStore.clear).toHaveBeenCalled();
        });
    });

    test("should initialize queue with new files", async () => {
        await fileChangeQueue.initialize();

        // Should have 2 new files in the queue
        expect(fileChangeQueue.getFileChangeCount()).toBe(2);

        const changes = fileChangeQueue.pollFileChanges(2);
        expect(changes[0].path).toBe("file1.md");
        expect(changes[0].reason).toBe("new");
        expect(changes[0].mtime).toBe(1000);
        expect(changes[1].path).toBe("file2.md");
        expect(changes[1].reason).toBe("new");
        expect(changes[1].mtime).toBe(2000);

        // Should have registered event callbacks
        expect(mockVault.on).toHaveBeenCalledTimes(4);
        expect(mockVault.on).toHaveBeenCalledWith(
            "create",
            expect.any(Function)
        );
        expect(mockVault.on).toHaveBeenCalledWith(
            "modify",
            expect.any(Function)
        );
        expect(mockVault.on).toHaveBeenCalledWith(
            "delete",
            expect.any(Function)
        );
        expect(mockVault.on).toHaveBeenCalledWith(
            "rename",
            expect.any(Function)
        );
    });

    test("should detect modified files", async () => {
        // Set up previous mtimes - both files exist in the index
        mockMTimeStore.getAllPaths = vi.fn(() => ["file1.md", "file2.md"]);
        mockMTimeStore.getMTime = vi.fn((path: string) => {
            if (path === "file1.md") return 999;  // Different from current mtime (1000)
            if (path === "file2.md") return 1999; // Different from current mtime (2000)
            return -1;
        });
        await fileChangeQueue.initialize();

        // Should have 2 modified files in the queue
        expect(fileChangeQueue.getFileChangeCount()).toBe(2);

        const changes = fileChangeQueue.pollFileChanges(2);
        expect(changes[0].path).toBe("file1.md");
        expect(changes[0].reason).toBe("modified");
        expect(changes[0].mtime).toBe(1000);
        expect(changes[0].forceReindex).toBeUndefined();
        expect(changes[1].path).toBe("file2.md");
        expect(changes[1].reason).toBe("modified");
        expect(changes[1].mtime).toBe(2000);
        expect(changes[1].forceReindex).toBeUndefined();
    });

    test("should detect deleted files", async () => {
        // Set up previous mtimes
        mockMTimeStore.getAllPaths = vi.fn(() => [
            "file1.md",
            "file2.md",
            "deleted.md",
        ]);
        mockMTimeStore.getMTime = vi.fn((path: string) => {
            if (path === "file1.md") return 1000;
            if (path === "file2.md") return 2000;
            if (path === "deleted.md") return 3000;
            return -1;
        });
        await fileChangeQueue.initialize();

        // Should have 1 deleted file in the queue
        expect(fileChangeQueue.getFileChangeCount()).toBe(1);

        const changes = fileChangeQueue.pollFileChanges(1);
        expect(changes[0].path).toBe("deleted.md");
        expect(changes[0].reason).toBe("deleted");
    });

    test("should enqueue all files", async () => {
        await fileChangeQueue.initialize();
        await fileChangeQueue.enqueueAllNotes();

        // Should have all files in the queue
        expect(fileChangeQueue.getFileChangeCount()).toBe(2);

        const changes = fileChangeQueue.pollFileChanges(2);
        expect(changes[0].path).toBe("file1.md");
        expect(changes[0].reason).toBe("modified");
        expect(changes[0].mtime).toBe(1000);
        expect(changes[0].forceReindex).toBe(true);
        expect(changes[1].path).toBe("file2.md");
        expect(changes[1].reason).toBe("modified");
        expect(changes[1].mtime).toBe(2000);
        expect(changes[1].forceReindex).toBe(true);
    });

    test("should poll changes from the queue", async () => {
        // Set up previous mtimes
        mockMTimeStore.getAllPaths = vi.fn(() => ["file2.md", "file3.md"]);
        mockMTimeStore.getMTime = vi.fn((path: string) => {
            if (path === "file2.md") return 1999;
            if (path === "file3.md") return 2999;
            return undefined;
        }) as unknown as (path: string) => number;
        await fileChangeQueue.initialize();

        expect(fileChangeQueue.getFileChangeCount()).toBe(3);

        const changes = fileChangeQueue.pollFileChanges(5);

        expect(changes).toHaveLength(3);
        expect(changes[0].path).toBe("file1.md");
        expect(changes[0].reason).toBe("new");
        expect(changes[0].mtime).toBe(1000);
        expect(changes[1].path).toBe("file2.md");
        expect(changes[1].reason).toBe("modified");
        expect(changes[1].mtime).toBe(2000);
        expect(changes[2].path).toBe("file3.md");
        expect(changes[2].reason).toBe("deleted");
    });

    test("should expose the stored indexable-text hash", () => {
        mockMTimeStore.getIndexableTextHash = vi
            .fn()
            .mockReturnValue("v1:stored");

        expect(fileChangeQueue.getIndexableTextHash("file1.md")).toBe(
            "v1:stored"
        );
        expect(mockMTimeStore.getIndexableTextHash).toHaveBeenCalledWith(
            "file1.md"
        );
    });

    test("requeue preserves the force-reindex flag", () => {
        const change = {
            path: "file1.md",
            reason: "modified" as const,
            mtime: 1000,
            forceReindex: true,
        };

        fileChangeQueue.requeue(change);

        expect(fileChangeQueue.pollFileChanges(1)).toEqual([change]);
    });

    describe("file change event callbacks", () => {
        let createCallback: (file: TFile) => void | Promise<void>;
        let modifyCallback: (file: TFile) => void | Promise<void>;
        let deleteCallback: (file: TFile) => void | Promise<void>;
        let renameCallback: (file: TFile, oldPath: string) => void | Promise<void>;
        const unregisterCreate = vi.fn();
        const unregisterModify = vi.fn();
        const unregisterDelete = vi.fn();
        const unregisterRename = vi.fn();

        beforeEach(async () => {
            vi.useFakeTimers();
            // Capture the callbacks when they're registered
            (mockVault.on as ReturnType<typeof vi.fn>).mockImplementation(
                (event: string, callback: (file: TFile, oldPath?: string) => void | Promise<void>) => {
                    if (event === "create") {
                        createCallback = callback;
                        return unregisterCreate;
                    }
                    if (event === "modify") {
                        modifyCallback = callback;
                        return unregisterModify;
                    }
                    if (event === "delete") {
                        deleteCallback = callback;
                        return unregisterDelete;
                    }
                    if (event === "rename") {
                        renameCallback = callback;
                        return unregisterRename;
                    }
                    return () => {
                        // Mock unregister function
                    };
                }
            );

            // Ensure offref is present for this mockVault
            mockVault.offref = vi.fn();
            mockMTimeStore.getAllPaths = vi.fn(() => ["file1.md", "file2.md"]);
            mockMTimeStore.getMTime = vi.fn((path: string) => {
                if (path === "file1.md") return 1000;
                if (path === "file2.md") return 2000;
                return -1;
            });
            await fileChangeQueue.initialize();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        test("should handle file creation events", async () => {
            // Mock the vault read function
            (mockVault.read as ReturnType<typeof vi.fn>).mockImplementation(
                (file: TFile) => {
                    if (file.path === "file3.md") return "new content";
                    return "";
                }
            );

            // Simulate a file creation event
            await createCallback(testFile3);

            // Should have added the file to the queue
            expect(fileChangeQueue.getFileChangeCount()).toBe(1);

            const changes = fileChangeQueue.pollFileChanges(1);
            expect(changes[0].path).toBe("file3.md");
            expect(changes[0].reason).toBe("new");
            expect(changes[0].mtime).toBe(3000);
        });

        test("should handle file modification events", async () => {
            expect(fileChangeQueue.getFileChangeCount()).toBe(0);

            // Mock the vault read function
            (mockVault.read as ReturnType<typeof vi.fn>).mockImplementation(
                (file: TFile) => {
                    if (file.path === "file1.md") return "modified content";
                    return "";
                }
            );

            // Simulate a file modification event
            await modifyCallback(testFile1);

            // Advance timers to trigger debounced callback
            vi.runAllTimers();

            // Should have added the file to the queue
            expect(fileChangeQueue.getFileChangeCount()).toBe(1);

            const changes = fileChangeQueue.pollFileChanges(1);
            expect(changes[0].path).toBe("file1.md");
            expect(changes[0].reason).toBe("modified");
            expect(changes[0].mtime).toBe(1000);
        });

        test("should handle multiple modify events for the same file", async () => {
            // Mock the vault read function 1
            (mockVault.read as ReturnType<typeof vi.fn>).mockImplementation(
                (file: TFile) => {
                    if (file.path === "file1.md") return "modified content 1";
                    return "";
                }
            );

            // Simulate a file modification event
            await modifyCallback(testFile1);

            // Mock the vault read function 2
            (mockVault.read as ReturnType<typeof vi.fn>).mockImplementation(
                (file: TFile) => {
                    if (file.path === "file1.md") return "modified content 2";
                    return "";
                }
            );

            // Simulate a file modification event
            await modifyCallback(testFile1);

            // Advance timers to trigger debounced callback
            vi.runAllTimers();

            // Should have added the file to the queue (only once due to debounce)
            expect(fileChangeQueue.getFileChangeCount()).toBe(1);

            const changes = fileChangeQueue.pollFileChanges(1);
            expect(changes[0].path).toBe("file1.md");
            expect(changes[0].reason).toBe("modified");
            expect(changes[0].mtime).toBe(1000);
        });

        test("should handle file deletion events", async () => {
            // Simulate a file deletion event
            await deleteCallback(testFile1);

            // Should have added the file to the queue
            expect(fileChangeQueue.getFileChangeCount()).toBe(1);

            const changes = fileChangeQueue.pollFileChanges(1);
            expect(changes[0].path).toBe("file1.md");
            expect(changes[0].reason).toBe("deleted");
        });

        test("should ignore non-markdown files", async () => {
            // Simulate events for a non-markdown file
            await createCallback(nonMarkdownFile);
            await modifyCallback(nonMarkdownFile);
            await deleteCallback(nonMarkdownFile);

            // Should not have added anything to the queue
            expect(fileChangeQueue.getFileChangeCount()).toBe(0);
        });

        test("#39.5: pure rename (mtime unchanged) produces a single 'renamed' change, preserving the existing embedding", () => {
            expect(fileChangeQueue.getFileChangeCount()).toBe(0);

            // file1.md was indexed with mtime=1000 (see beforeEach mockMTimeStore).
            // Obsidian rename keeps content (and therefore mtime) intact, so
            // there's no reason to re-embed. The queue should mark this as a
            // path-only "renamed" change rather than delete + re-embed.
            const renamedFile = createMockTFile("renamed.md", 1000);
            renameCallback(renamedFile, "file1.md");

            expect(fileChangeQueue.getFileChangeCount()).toBe(1);
            const [change] = fileChangeQueue.pollFileChanges(1);
            expect(change.reason).toBe("renamed");
            expect(change.path).toBe("renamed.md");
            expect(change.oldPath).toBe("file1.md");
            expect(change.mtime).toBe(1000);
        });

        test("#39.5: rename combined with a content change (mtime differs) still falls back to delete + re-embed", () => {
            expect(fileChangeQueue.getFileChangeCount()).toBe(0);

            // Same path swap, but the file's mtime is now newer than what we
            // had indexed (1000) — content really did change, so we must
            // re-embed rather than carry the old embedding to the new path.
            const renamedFile = createMockTFile("renamed.md", 1500);
            renameCallback(renamedFile, "file1.md");

            expect(fileChangeQueue.getFileChangeCount()).toBe(2);
            const changes = fileChangeQueue.pollFileChanges(2);
            expect(changes[0].path).toBe("file1.md");
            expect(changes[0].reason).toBe("deleted");
            expect(changes[1].path).toBe("renamed.md");
            expect(changes[1].reason).toBe("new");
            expect(changes[1].mtime).toBe(1500);
        });

        test("should handle file rename to excluded folder", () => {
            expect(fileChangeQueue.getFileChangeCount()).toBe(0);

            // Mock settings with exclusion patterns
            mockSettingsService.get = vi.fn().mockReturnValue({
                excludeFolderPatterns: ["excluded/**"],
            });

            // Create a renamed file to excluded folder
            const renamedFile = createMockTFile("excluded/renamed.md", 1000);

            // Simulate a file rename event
            renameCallback(renamedFile, "file1.md");

            // Should have added only 1 change: delete old path (no new path added)
            expect(fileChangeQueue.getFileChangeCount()).toBe(1);

            const changes = fileChangeQueue.pollFileChanges(1);
            expect(changes[0].path).toBe("file1.md");
            expect(changes[0].reason).toBe("deleted");
        });

        test("a note created or edited inside an excluded folder is not queued", () => {
            mockSettingsService.get = vi.fn().mockReturnValue({
                excludeFolderPatterns: ["excluded/**"],
                indexingDelaySeconds: 0,
            });
            const excluded = createMockTFile("excluded/new.md", 5000);

            createCallback(excluded);
            modifyCallback(excluded);
            vi.runAllTimers();

            expect(fileChangeQueue.getFileChangeCount()).toBe(0);
            expect(mockErroredStore.delete).not.toHaveBeenCalledWith("excluded/new.md");
        });

        describe("a note edited while a path pattern excludes it", () => {
            const note = createMockTFile("folder/note.md", 5000);
            const setPatterns = (patterns: string[]) => {
                mockSettingsService.get = vi.fn().mockReturnValue({
                    excludeFolderPatterns: patterns,
                    indexingDelaySeconds: 0,
                });
                settingsChanges.next({ excludeFolderPatterns: patterns });
                fileChangeQueue.settleTypedRules();
                vi.runAllTimers();
            };
            const editWhileExcluded = (indexedMtime: number | undefined) => {
                mockVault.getAbstractFileByPath = vi.fn().mockReturnValue(note);
                mockMTimeStore.getMTime = vi.fn().mockReturnValue(indexedMtime);
                setPatterns(["folder/"]);
                modifyCallback(note);
                vi.runAllTimers();
            };

            test("is queued once when the pattern goes away before it is applied", () => {
                editWhileExcluded(1000);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);

                setPatterns([]);
                expect(fileChangeQueue.pollFileChanges(10)).toEqual([
                    { path: "folder/note.md", reason: "modified", mtime: 5000 },
                ]);

                setPatterns(["other/"]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);
            });

            test("waits while another pattern still excludes it", () => {
                editWhileExcluded(1000);

                setPatterns(["fold*/"]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);

                setPatterns([]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(1);
            });

            test("is left to Apply rules once the pattern was applied", async () => {
                setPatterns(["folder/"]);
                await fileChangeQueue.applyExclusionPatterns();
                fileChangeQueue.pollFileChanges(100);
                editWhileExcluded(undefined);
                setPatterns([]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);
            });

            test("is not queued by another setting or after cleanup", () => {
                editWhileExcluded(1000);
                mockSettingsService.get = vi.fn().mockReturnValue({ excludeFolderPatterns: [], indexingDelaySeconds: 0 });
                settingsChanges.next({ indexingDelaySeconds: 0 });
                fileChangeQueue.settleTypedRules();
                vi.runAllTimers();
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);

                fileChangeQueue.cleanup();
                setPatterns([]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);
            });

            test("is forgotten when the note is gone", () => {
                editWhileExcluded(1000);
                mockVault.getAbstractFileByPath = vi.fn().mockReturnValue(null);
                setPatterns([]);
                expect(fileChangeQueue.getFileChangeCount()).toBe(0);
            });
        });

        test("deleting a note drops its pending debounced edit", () => {
            mockSettingsService.get = vi.fn().mockReturnValue({
                excludeFolderPatterns: [],
                indexingDelaySeconds: 1,
            });

            modifyCallback(testFile1);
            deleteCallback(testFile1);
            vi.runAllTimers();

            const changes = fileChangeQueue.pollFileChanges(10);
            expect(changes.map((change) => change.reason)).toEqual(["deleted"]);
        });

        test("should unregister callbacks on cleanup", async () => {
            // Clean up the queue
            fileChangeQueue.cleanup();

            // Should have called vault.offref for each event ref
            expect(mockVault.offref).toHaveBeenCalledTimes(4);
        });
    });

    test("applying exclusion patterns ignores notes whose only change is their mtime", async () => {
        mockMTimeStore.getAllPaths = vi.fn(() => ["file1.md", "file2.md"]);
        // file1 was edited since it was indexed; that is not an exclusion change
        mockMTimeStore.getMTime = vi.fn((path: string) => (path === "file1.md" ? 999 : 2000));

        expect(fileChangeQueue.previewExclusionApplication()).toEqual({ removed: 0, added: 0 });
        await fileChangeQueue.applyExclusionPatterns();
        expect(fileChangeQueue.getFileChangeCount()).toBe(0);
    });

    describe("markFileChangeProcessed", () => {
        test("should persist mtime and hash for new files", async () => {
            // Create a file change
            const change = {
                path: "file1.md",
                reason: "new" as const,
                mtime: 1234,
            };
            // Mark the change as processed
            await fileChangeQueue.markNoteChangeProcessed(change, "v1:new");
            expect(mockMTimeStore.setMetadata).toHaveBeenCalledWith(
                "file1.md",
                1234,
                "v1:new"
            );
        });

        test("should persist mtime and hash for modified files", async () => {
            // Create a file change
            const change = {
                path: "file1.md",
                reason: "modified" as const,
                mtime: 2345,
            };
            // Mark the change as processed
            await fileChangeQueue.markNoteChangeProcessed(change, "v1:modified");
            expect(mockMTimeStore.setMetadata).toHaveBeenCalledWith(
                "file1.md",
                2345,
                "v1:modified"
            );
        });

        test("should persist a zero mtime", async () => {
            const change = {
                path: "file1.md",
                reason: "modified" as const,
                mtime: 0,
            };

            await fileChangeQueue.markNoteChangeProcessed(change, "v1:zero");

            expect(mockMTimeStore.setMetadata).toHaveBeenCalledWith(
                "file1.md",
                0,
                "v1:zero"
            );
        });

        test("should not update mtime store for deleted files", async () => {
            // Create a file change
            const change = { path: "file1.md", reason: "deleted" as const };
            // Mark the change as processed
            await fileChangeQueue.markNoteChangeProcessed(change);
            expect(mockMTimeStore.deleteMTime).toHaveBeenCalledWith("file1.md");
        });

        test("#39.5: pure rename atomically carries metadata from oldPath", async () => {
            const change = {
                path: "renamed.md",
                reason: "renamed" as const,
                oldPath: "file1.md",
                mtime: 1000,
            };
            await fileChangeQueue.markNoteChangeProcessed(change);
            expect(mockMTimeStore.moveMetadata).toHaveBeenCalledWith(
                "file1.md",
                "renamed.md",
                1000,
                undefined
            );
            expect(mockMTimeStore.deleteMTime).not.toHaveBeenCalled();
        });

        test("pure rename uses a freshly computed hash override", async () => {
            const change = {
                path: "renamed.md",
                reason: "renamed" as const,
                oldPath: "file1.md",
                mtime: 1000,
            };

            await fileChangeQueue.markNoteChangeProcessed(change, "v1:fresh");

            expect(mockMTimeStore.moveMetadata).toHaveBeenCalledWith(
                "file1.md",
                "renamed.md",
                1000,
                "v1:fresh"
            );
        });
    });

    describe("persistence of unprocessed files", () => {
        const testFile1 = createMockTFile("file1.md", 1000);
        const testFile2 = createMockTFile("file2.md", 2000);

        beforeEach(async () => {
            // Reset mocks
            mockVault = {
                getMarkdownFiles: vi
                    .fn()
                    .mockReturnValue([testFile1, testFile2]),
                read: vi.fn().mockImplementation(async (file: TFile) => {
                    if (file.path === "file1.md") return "content1";
                    if (file.path === "file2.md") return "content2";
                    return "";
                }),
                on: vi.fn().mockImplementation((_event, _callback) => {
                    // Return a function that can be called to unregister the event
                    return () => {
                        // Mock unregister function
                    };
                }),
                offref: vi.fn(),
            };
            mockMTimeStore = {
                getMTime: vi.fn(),
                getIndexableTextHash: vi.fn(),
                clearIndexableTextHash: vi.fn().mockResolvedValue(undefined),
                setMetadata: vi.fn(),
                moveMetadata: vi.fn(),
                deleteMTime: vi.fn(),
                getAllPaths: vi.fn(),
            } as unknown as IndexedNoteMTimeStore;
        });

        test("should not re-queue unprocessed files after polling and re-initialization", async () => {
            // Set up previous mtimes
            mockMTimeStore.getAllPaths = vi.fn(() => ["file1.md", "file2.md"]);
            mockMTimeStore.getMTime = vi.fn((path: string) => {
                if (path === "file1.md") return 1500;
                if (path === "file2.md") return 2500;
                return -1;
            });
            fileChangeQueue = new NoteChangeQueue(
                mockVault as unknown as Vault,
                mockMetadataCache,
                mockMTimeStore,
                mockSettingsService,
                mockErroredStore
            );
            await fileChangeQueue.initialize();
            let changes = fileChangeQueue.pollFileChanges(5);
            expect(changes).toHaveLength(2);
            // cleanup without marking the file as processed
            fileChangeQueue.cleanup();
            // initialize the queue again (= plugin reload)
            fileChangeQueue = new NoteChangeQueue(
                mockVault as unknown as Vault,
                mockMetadataCache,
                mockMTimeStore,
                mockSettingsService,
                mockErroredStore
            );
            await fileChangeQueue.initialize();
            // the queue should have changes from the previous run
            // because they were not marked as processed
            changes = fileChangeQueue.pollFileChanges(5);
            expect(changes).toHaveLength(2);
        });
    });

    describe("frontmatter exclusion in sync analysis (frontmatter-exclusion spec §2)", () => {
        beforeEach(() => {
            mockSettingsService.get = vi.fn().mockReturnValue({
                excludeFolderPatterns: [],
                excludeFrontmatterRules: ["tags: noindex"],
                indexingDelaySeconds: 0,
            });
            // file1.md carries the exclusion tag; file2.md has no frontmatter
            mockMetadataCache.getFileCache = vi
                .fn()
                .mockImplementation((file: TFile) =>
                    file.path === "file1.md"
                        ? { frontmatter: { tags: ["noindex"] } }
                        : null
                );
            fileChangeQueue = new NoteChangeQueue(
                mockVault as unknown as Vault,
                mockMetadataCache,
                mockMTimeStore,
                mockSettingsService,
                mockErroredStore
            );
        });

        test("initialize does not queue a frontmatter-excluded note for indexing", async () => {
            await fileChangeQueue.initialize();
            const changes = fileChangeQueue.pollFileChanges(5);
            expect(changes).toEqual([
                { path: "file2.md", reason: "new", mtime: 2000 },
            ]);
        });

        test("an indexed note that is now frontmatter-excluded is queued for removal", async () => {
            mockMTimeStore.getAllPaths = vi.fn(() => ["file1.md"]);
            mockMTimeStore.getMTime = vi.fn(() => 1000);
            await fileChangeQueue.initialize();
            const changes = fileChangeQueue.pollFileChanges(5);
            expect(changes).toContainEqual({
                path: "file1.md",
                reason: "deleted",
            });
        });

        test("enqueueAllNotes skips frontmatter-excluded notes", async () => {
            await fileChangeQueue.enqueueAllNotes();
            const changes = fileChangeQueue.pollFileChanges(5);
            expect(changes.map((c) => c.path)).toEqual(["file2.md"]);
        });
    });
});
