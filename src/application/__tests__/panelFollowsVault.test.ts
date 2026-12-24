import type { NoteRepository } from "@/domain/repository/NoteRepository";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import { TFile, type Vault } from "obsidian";
import { BehaviorSubject, Subject } from "rxjs";
import { describe, expect, test } from "vitest";
import type { SettingsService, SimilarNotesSettings } from "../SettingsService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

type Listener = (file: TFile, oldPath?: string) => void;

/**
 * A vault that behaves like Obsidian's for these events: a rename changes the
 * path of the same TFile, a deleted file is gone before "delete" is sent.
 */
class FakeVault {
    readonly files = new Map<string, TFile>();
    readonly titles = new Map<TFile, string>();
    private readonly listeners = new Map<object, [string, Listener]>();

    add(path: string, mtime = 1): TFile {
        const file = Object.assign(new TFile(path), { stat: { mtime, ctime: mtime, size: 1 } });
        this.files.set(path, file);
        return file;
    }
    getFileByPath(path: string): TFile | null {
        return this.files.get(path) ?? null;
    }
    on(event: string, listener: Listener): object {
        const ref = {};
        this.listeners.set(ref, [event, listener]);
        return ref;
    }
    offref(ref: object): void {
        this.listeners.delete(ref);
    }
    get listenerCount(): number {
        return this.listeners.size;
    }
    rename(oldPath: string, path: string): void {
        const file = this.files.get(oldPath)!;
        this.files.delete(oldPath);
        Object.assign(file, new TFile(path));
        this.files.set(path, file);
        this.send("rename", file, oldPath);
    }
    remove(path: string): void {
        const file = this.files.get(path)!;
        this.files.delete(path);
        this.send("delete", file);
    }
    private send(event: string, file: TFile, oldPath?: string): void {
        for (const [name, listener] of this.listeners.values()) {
            if (name === event) listener(file, oldPath);
        }
    }
}

const PATHS = ["open.md", "other.md", "alpha.md", "beta.md", "gamma.md"];

function setup() {
    const excluded = new Set<string>();
    const vault = new FakeVault();
    for (const path of PATHS) vault.add(path);
    // The index as the search reads it: the paths it knows, in result order.
    const index = ["alpha.md", "beta.md", "gamma.md"];
    let searches = 0;
    const limit = 2;
    const finder = {
        findSimilarNotesWithStatus: async () => {
            searches++;
            const notes = index
                .slice(0, limit)
                .map((p) => new SimilarNote(new TFile(p).basename, p, 0.9, "body", "source"));
            return { notes, status: "ok" };
        },
    } as unknown as SimilarNoteFinder;
    const noteRepository = {
        findByFile: async (file: TFile) => ({ path: file.path, title: file.basename, content: "text", links: [] }),
        getLinkedPaths: async () => [],
    } as unknown as NoteRepository;
    const settings = {
        modelProvider: "builtin",
        includeFrontmatter: false,
        noteDisplayMode: "smart",
        sidebarResultCount: limit,
        bottomResultCount: limit,
        minSimilarityThreshold: 0,
        excludeRegexPatterns: [],
    } as unknown as SimilarNotesSettings;
    const settingsService = {
        get: () => settings,
        getNewSettingsObservable: () => new Subject(),
    } as unknown as SettingsService;
    const coordinator = new SimilarNoteCoordinator(
        vault as unknown as Vault,
        noteRepository,
        finder,
        settingsService,
        (path) => excluded.has(path),
        (file, fallback) => vault.titles.get(file) ?? fallback
    );
    const pending$ = new BehaviorSubject(0);
    coordinator.watchPendingIndexCount(pending$);
    const stop = coordinator.watchVault();

    let view!: { rows: string[]; reason?: string };
    coordinator.getNoteBottomViewModelObservable().subscribe((v) => {
        view = { rows: v.similarNoteEntries.map((e) => `${e.title} <${e.file.path}>`), reason: v.emptyReason?.kind };
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return {
        vault,
        excluded,
        coordinator,
        stop,
        open: (path: string) => coordinator.onFileOpen(vault.files.get(path)!),
        rows: () => view.rows,
        reason: () => view.reason,
        searches: () => searches,
        /** The indexing loop takes the queued change and the queue empties. */
        indexed: async (change: () => void) => {
            pending$.next(1);
            change();
            pending$.next(0);
            await settle();
        },
        index,
    };
}

const ALPHA = "alpha <alpha.md>", BETA = "beta <beta.md>", GAMMA = "gamma <gamma.md>";

describe("the panel follows renames and deletions of its results", () => {
    test("a deleted result leaves the shown list at once, and the next best note takes its place", async () => {
        const t = setup();
        await t.open("open.md");
        expect(t.rows()).toEqual([ALPHA, BETA]);
        t.vault.remove("alpha.md");
        expect(t.rows()).toEqual([BETA]);
        await t.indexed(() => t.index.shift());
        expect(t.rows()).toEqual([BETA, GAMMA]);
        expect(t.searches()).toBe(2);
    });

    test("a note deleted while another note is open is not in the list on return", async () => {
        const t = setup();
        await t.open("open.md");
        await t.open("other.md");
        t.vault.remove("alpha.md");
        await t.indexed(() => t.index.shift());
        await t.open("open.md");
        expect(t.rows()).toEqual([BETA, GAMMA]);
    });

    test("deleting many results searches once, after the queue has emptied", async () => {
        const t = setup();
        await t.open("open.md");
        t.vault.remove("alpha.md");
        t.vault.remove("beta.md");
        expect(t.rows()).toEqual([]);
        expect(t.reason()).toBe("none");
        expect(t.searches()).toBe(1);
        await t.indexed(() => t.index.splice(0, 2));
        expect(t.rows()).toEqual([GAMMA]);
        expect(t.searches()).toBe(2);
    });

    test("a renamed result shows its new name at once and after coming back, without a new search", async () => {
        const t = setup();
        await t.open("open.md");
        await t.open("other.md");
        expect(t.searches()).toBe(2);
        t.vault.rename("alpha.md", "sub/new.md");
        expect(t.rows()).toEqual(["new <sub/new.md>", BETA]);
        await t.indexed(() => t.index.splice(0, 1, "sub/new.md"));
        expect(t.searches()).toBe(2);
        await t.open("open.md");
        expect(t.rows()).toEqual(["new <sub/new.md>", BETA]);
        expect(t.searches()).toBe(2);
    });

    test("a title property edited since the search shows on return", async () => {
        const t = setup();
        await t.open("open.md");
        await t.open("other.md");
        t.vault.titles.set(t.vault.files.get("beta.md")!, "Readable");
        await t.open("open.md");
        expect(t.rows()).toEqual([ALPHA, "Readable <beta.md>"]);
        expect(t.searches()).toBe(2);
    });

    test("a result moved to an excluded place leaves the shown list", async () => {
        const t = setup();
        await t.open("open.md");
        t.excluded.add("private/alpha.md");
        t.vault.rename("alpha.md", "private/alpha.md");
        expect(t.rows()).toEqual([BETA]);
        await t.indexed(() => t.index.shift());
        expect(t.rows()).toEqual([BETA, GAMMA]);
    });

    test("changes to notes outside the shown list leave the panel alone", async () => {
        const t = setup();
        await t.open("open.md");
        let updates = 0;
        t.coordinator.getNoteBottomViewModelObservable().subscribe(() => updates++);
        t.vault.rename("gamma.md", "delta.md");
        t.vault.remove("other.md");
        expect(updates).toBe(1); // the current value on subscribing
        expect(t.rows()).toEqual([ALPHA, BETA]);
    });

    test("stops listening to the vault when told to", async () => {
        const t = setup();
        expect(t.vault.listenerCount).toBeGreaterThan(0);
        t.stop();
        expect(t.vault.listenerCount).toBe(0);
    });
});

describe("renaming the open note", () => {
    test("a new note at the old path does not get the old note's list", async () => {
        const t = setup();
        await t.open("open.md");
        t.vault.rename("open.md", "Named.md");
        t.vault.add("open.md");
        t.index.splice(0, 3, "gamma.md");
        await t.open("open.md");
        expect(t.rows()).toEqual([GAMMA]);
    });
});
