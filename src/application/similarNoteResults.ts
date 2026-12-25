import type { EmptyReason, SimilarNoteEntry } from "@/components/NoteBottomViewReact";
import { Note } from "@/domain/model/Note";
import type { SimilarNote } from "@/domain/model/SimilarNote";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import type { SimilarNoteSearchStatus } from "@/domain/service/SimilarNoteFinder";
import log from "loglevel";
import type { TFile, Vault } from "obsidian";
import { isCloudProvider } from "@/utils/cloudProvider";
import { isTextExcluded } from "@/utils/frontmatterText";
import { applyExclusionPatternLists } from "@/utils/indexableText";
import { rulesInUse } from "@/utils/noteExclusion";
import { serverFailureReason } from "./serverFailureReason";
import type { SimilarNotesSettings } from "./SettingsService";

export interface SimilarNotesWithStatus {
    notes: SimilarNoteEntry[];
    status: SimilarNoteSearchStatus;
    /** What the embedding threw ("embedding-failed" only, never cached). */
    error?: unknown;
    partial: boolean;
}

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
 * Whether a search result may be served again. Not a failed embedding
 * (reopening the note should retry, as the panel tells the user) or an empty
 * search while other notes are still being indexed (results fill in as
 * indexing progresses). Nor a skipped search for an excluded note: the cache
 * is bypassed while it stays excluded, and once included again it must search.
 */
export function isCacheable(
    status: SimilarNoteSearchStatus,
    resultCount: number,
    pendingOthers: number
): boolean {
    return (
        status !== "embedding-failed" &&
        status !== "ad-hoc-disallowed" &&
        !(resultCount === 0 && pendingOthers > 0)
    );
}

/** The settings every panel view model carries. */
export function panelDisplaySettings(settings: SimilarNotesSettings) {
    return {
        showLinkButton: settings.showLinkButton,
        noteDisplayMode: settings.noteDisplayMode,
        sidebarResultCount: settings.sidebarResultCount,
        bottomResultCount: settings.bottomResultCount,
    };
}

type SettingKey = keyof SimilarNotesSettings;

/** A list found before one of these changed lacks what it now has to show. */
const NEEDS_SEARCH: SettingKey[] = [
    "includeFrontmatter", "sidebarResultCount", "bottomResultCount", "showSourceChunk",
];

/** Which rows a list has, and what is in them. */
const CHANGES_ROWS: SettingKey[] = [
    "sidebarResultCount", "bottomResultCount", "minSimilarityThreshold", "titleProperty",
    "showSourceChunk", "excludeFolderPatterns", "excludeFrontmatterRules",
];

/** How the same rows are drawn: every view model carries these. */
const CHANGES_DISPLAY: SettingKey[] = ["noteDisplayMode", "showLinkButton"];

const hasAny = (changed: Partial<SimilarNotesSettings>, keys: SettingKey[]) =>
    keys.some((key) => changed[key] !== undefined);

export const outdatesKeptLists = (changed: Partial<SimilarNotesSettings>) => hasAny(changed, NEEDS_SEARCH);
export const changesRows = (changed: Partial<SimilarNotesSettings>) => hasAny(changed, CHANGES_ROWS);
/** Whether a list on the page looks different (obsidian-host-integration spec §7). */
export const changesShownLists = (changed: Partial<SimilarNotesSettings>) =>
    changesRows(changed) || hasAny(changed, CHANGES_DISPLAY);

/**
 * The open note as the search reads it. When it has no indexed chunks (not
 * yet indexed, or excluded from the index), the finder embeds this content on
 * the fly, and for a remote provider that means sending it to the API. Strip
 * regex-excluded content first so the query side never embeds text the index
 * side would have removed (frontmatter-exclusion spec §2.1).
 */
export function queryNote(rawNote: Note, patternLists: string[][]): Note {
    return new Note(
        rawNote.path,
        rawNote.title,
        applyExclusionPatternLists(rawNote.content ?? "", patternLists),
        rawNote.links
    );
}

/**
 * Redoes the list of the note at `shownFor` after a change in the vault; the
 * same array when the change does not touch it.
 */
export type RowRefresh = (rows: SimilarNoteEntry[], shownFor: string | undefined) => SimilarNoteEntry[];

/** The "linked" tags of the note at `path`, whose links are now `linkedPaths`. */
export function linkRefresh(path: string, linkedPaths: string[]): RowRefresh {
    const linked = new Set(linkedPaths);
    return (rows, shownFor) =>
        shownFor === path && rows.some((row) => row.isLinked !== linked.has(row.file.path))
            ? rows.map((row) => ({ ...row, isLinked: linked.has(row.file.path) }))
            : rows;
}

/**
 * Only the row of the note the event is for. Renaming a folder sends one
 * event per note, and until its own event comes a note may be missing from
 * the vault under its new path: looking the other rows up dropped them.
 */
export function rowRefresh(
    path: string,
    gone: boolean,
    titleOf: (file: TFile, fallback: string) => string
): RowRefresh {
    const redo = (row: SimilarNoteEntry) =>
        gone ? [] : [{ ...row, title: titleOf(row.file, row.file.basename) }];
    return (rows) =>
        rows.some((row) => row.file.path === path)
            ? rows.flatMap((row) => (row.file.path === path ? redo(row) : [row]))
            : rows;
}

/**
 * Calls back with a renamed or deleted file's path, the path it had and
 * whether it was deleted. Returns the function that stops it.
 */
export function onNoteMovedOrDeleted(
    vault: Vault,
    callback: (path: string, oldPath: string, deleted: boolean) => void
): () => void {
    const refs = [
        vault.on("rename", (file, oldPath) => callback(file.path, oldPath, false)),
        vault.on("delete", (file) => callback(file.path, file.path, true)),
    ];
    return () => refs.forEach((ref) => vault.offref(ref));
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

/**
 * Rows found earlier, as the vault is now: a renamed note or an edited title
 * property shows its current title, a deleted note's row is gone.
 */
export function currentEntries(
    vault: Vault,
    entries: SimilarNoteEntry[],
    titleOf: (file: TFile, fallback: string) => string
): SimilarNoteEntry[] {
    return entries.flatMap((entry) => {
        // Obsidian keeps one TFile per note and changes its path on a rename.
        const file = vault.getFileByPath(entry.file.path);
        return file ? [{ ...entry, file, title: titleOf(file, file.basename) }] : [];
    });
}

export function panelEmptyReason({
    status, error, rawCount, threshold, provider, openaiUrl, pendingOthers, pendingTotal,
}: {
    status: SimilarNoteSearchStatus;
    /** What the embedding threw, with "embedding-failed". */
    error?: unknown;
    rawCount: number;
    threshold: number;
    provider: string;
    openaiUrl?: string;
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
        return (
            serverFailureReason(error, { provider, openaiUrl, scope: "note" }) ?? {
                kind: "embedding-failed",
            }
        );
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
    const rules = rulesInUse(settings).excludeFrontmatterRules;
    if (rules.length === 0) return true;
    const { content } = await notes.findByFile(file, false);
    return !isTextExcluded(content ?? "", rules);
}
