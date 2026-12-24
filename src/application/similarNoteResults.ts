import type { EmptyReason, SimilarNoteEntry } from "@/components/NoteBottomViewReact";
import type { SimilarNote } from "@/domain/model/SimilarNote";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteSearchStatus } from "@/domain/service/SimilarNoteFinder";
import log from "loglevel";
import type { TFile, Vault } from "obsidian";
import { isCloudProvider } from "@/utils/cloudProvider";
import { isTextExcluded } from "@/utils/frontmatterText";
import type { SimilarNotesSettings } from "./SettingsService";

export interface SimilarNoteCacheEntry {
    mtime: number;
    notes: SimilarNoteEntry[];
    status: SimilarNoteSearchStatus;
    // Searched while other notes were still queued: the index was not
    // complete, so the list may be short. Dropped once nothing else is
    // queued for this path.
    partial: boolean;
}

const MAX_CACHE_SIZE = 20;

/** Search results per note path, oldest dropped past MAX_CACHE_SIZE. */
export class SimilarNoteCache {
    private readonly entries = new Map<string, SimilarNoteCacheEntry>();

    get(path: string): SimilarNoteCacheEntry | undefined {
        return this.entries.get(path);
    }

    has(path: string): boolean {
        return this.entries.has(path);
    }

    set(path: string, entry: SimilarNoteCacheEntry) {
        this.entries.set(path, entry);
        if (this.entries.size > MAX_CACHE_SIZE) {
            // Narrow through the iterator result rather than a cast: no
            // assertion, and `value` is a string whatever lib types apply.
            const oldest = this.entries.keys().next();
            if (!oldest.done) this.entries.delete(oldest.value);
        }
    }

    delete(path: string) {
        this.entries.delete(path);
    }

    clear() {
        this.entries.clear();
    }

    /**
     * A list found on an incomplete index is not final: once nothing else is
     * queued for its note, drop it so the next open searches again.
     */
    dropCompletedPartial(pendingOtherThan: (path: string) => number) {
        for (const [path, entry] of this.entries) {
            if (entry.partial && pendingOtherThan(path) === 0) {
                this.entries.delete(path);
            }
        }
    }
}

/**
 * Turn the finder's results into panel rows. A result whose file is gone
 * from the vault (renamed or moved before the index caught up) is dropped.
 */
export function toSimilarNoteEntries(
    vault: Vault,
    similarNotes: SimilarNote[],
    showSourceChunk: boolean,
    titleOf: (file: TFile, fallback: string) => string = (_file, fallback) => fallback
): SimilarNoteEntry[] {
    const entries: SimilarNoteEntry[] = [];
    for (const similarNote of similarNotes) {
        const file: TFile | null = vault.getFileByPath(similarNote.path);
        if (file === null) {
            log.error(
                `Stale data detected: similar note not found in vault (path: ${similarNote.path}). ` +
                    `This may indicate the file was renamed/moved but the index was not updated.`
            );
            continue;
        }
        entries.push({
            file,
            title: titleOf(file, similarNote.title),
            similarity: similarNote.similarity,
            preview: similarNote.similarChunk,
            sourceChunk: showSourceChunk ? similarNote.sourceChunk : undefined,
            isLinked: similarNote.isLinked,
        });
    }
    return entries;
}

export function panelEmptyReason({
    status, rawCount, threshold, provider, pendingOthers, pendingTotal,
}: {
    status: SimilarNoteSearchStatus;
    rawCount: number;
    threshold: number;
    provider: string;
    pendingOthers: number;
    pendingTotal: number;
}): EmptyReason {
    if (status === "empty-content") {
        return { kind: "unwritten" };
    }
    if (status === "ad-hoc-disallowed") {
        return { kind: "excluded-cloud", provider: provider === "gemini" ? "Gemini" : "OpenAI" };
    }
    if (status === "embedding-failed") {
        return { kind: "embedding-failed" };
    }
    if (rawCount > 0) {
        return { kind: "below-threshold", threshold };
    }
    if (pendingOthers > 0) {
        return { kind: "indexing", remaining: pendingTotal };
    }
    return { kind: "none" };
}

/**
 * Whether opening the note may embed its text on the fly. Excluded notes have
 * no indexed chunks, so opening one would; with a cloud provider that sends
 * the text off the device, which the user opted out of by excluding it
 * (frontmatter-exclusion spec §2.1). Local providers keep the panel.
 * `isExcluded` reads the metadata cache, which has no properties for a note
 * the app has not parsed yet, so the text itself is checked as well.
 */
export async function mayEmbedOnOpen(
    file: TFile,
    settings: SimilarNotesSettings,
    isExcluded: (path: string) => boolean,
    notes: NoteRepository
): Promise<boolean> {
    if (!isCloudProvider(settings.modelProvider)) return true;
    if (isExcluded(file.path)) return false;
    const rules = settings.excludeFrontmatterRules ?? [];
    if (rules.length === 0) return true;
    const { content } = await notes.findByFile(file, false);
    return !isTextExcluded(content ?? "", rules);
}
