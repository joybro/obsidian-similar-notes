import type { NoteRepository } from "@/domain/repository/NoteRepository";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { SimilarNoteFinder } from "@/domain/service/SimilarNoteFinder";
import { TFile, type Vault } from "obsidian";
import { Subject } from "rxjs";
import { expect, test } from "vitest";
import type { SettingsService } from "../SettingsService";
import { SimilarNoteCoordinator } from "../SimilarNoteCoordinator";

test("the panel shows results found after the open note was renamed", async () => {
    const note = (path: string, mtime: number) =>
        Object.assign(new TFile(path), { stat: { mtime, ctime: 1, size: 1 } });
    const open = note("Untitled.md", 1);
    const alpha = note("alpha.md", 1);
    const results: SimilarNote[] = [];
    const coordinator = new SimilarNoteCoordinator(
        { getFileByPath: (path: string) => [open, alpha].find((f) => f.path === path) ?? null } as unknown as Vault,
        {
            findByFile: async (file: TFile) => ({ path: file.path, title: file.basename, content: "text", links: [] }),
        } as unknown as NoteRepository,
        { findSimilarNotesWithStatus: async () => ({ notes: [...results], status: "ok" }) } as unknown as SimilarNoteFinder,
        {
            get: () => ({
                modelProvider: "builtin",
                minSimilarityThreshold: 0,
                sidebarResultCount: 5,
                bottomResultCount: 5,
            }),
            getNewSettingsObservable: () => new Subject(),
        } as unknown as SettingsService
    );
    let rows: string[] = [];
    coordinator.getNoteBottomViewModelObservable().subscribe((view) => {
        rows = view.similarNoteEntries.map((entry) => entry.title);
    });
    await coordinator.onFileOpen(open);
    expect(rows).toEqual([]);

    // Obsidian changes the path of the same TFile and sends no file-open.
    Object.assign(open, note("Coffee log.md", 2));
    results.push(new SimilarNote("alpha", "alpha.md", 0.9, "body", "source"));
    // What the indexing service calls once the edited note is indexed.
    await coordinator.emitNoteBottomViewModelFromPath("Coffee log.md");
    expect(rows).toEqual(["alpha"]);
});
