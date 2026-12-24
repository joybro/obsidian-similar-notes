import type { App, PaneType } from "obsidian";
import { Notice, TFile } from "obsidian";
import { logRejection } from "@/utils/logRejection";
import { getTargetMarkdownView } from "@/utils/viewUtils";
import { paneFor } from "./openPane";

// Characters illegal in OS file names plus Obsidian link-sensitive characters.
const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|#^[\]]/g;

export function sanitizeFileName(raw: string): string {
    return raw
        .replace(ILLEGAL_FILENAME_CHARS, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * Create a note whose title is the (sanitized) search query, in Obsidian's
 * configured default new-note location, and open it. Returns false (no-op) for
 * an empty query or when the note cannot be created (a Notice says why); opens
 * the existing note instead of duplicating on a name clash.
 *
 * NOTE: `getNewFileParent` / `vault.create` signatures verified against the
 * Obsidian API; if a future API change breaks this, re-check the docs.
 */
export async function createNoteFromQuery(app: App, query: string): Promise<boolean> {
    const baseName = sanitizeFileName(query);
    if (!baseName) return false;

    const sourcePath = app.workspace.getActiveFile()?.path ?? "";
    const parent = app.fileManager.getNewFileParent(sourcePath);
    // The vault root folder's path is "/": prefixing it would give "//name.md",
    // which vault.create normalizes but openLinkText and getAbstractFileByPath
    // do not find, so Obsidian created and opened a second empty "name 1.md".
    const folderPath = parent?.path && parent.path !== "/" ? parent.path : "";
    const folderPrefix = folderPath ? `${folderPath}/` : "";
    const targetPath = `${folderPrefix}${baseName}.md`;

    const existing = app.vault.getAbstractFileByPath(targetPath);
    if (existing) {
        logRejection(app.workspace.openLinkText(targetPath, sourcePath, false), "open note");
        return true;
    }

    try {
        await app.vault.create(targetPath, "");
    } catch (error) {
        // The caller fires this without awaiting; a rejection here would be
        // silent. Say why and return false so the modal keeps the query.
        const reason = error instanceof Error ? error.message : String(error);
        new Notice(`Similar Notes: could not create ${baseName}.md: ${reason}`);
        return false;
    }
    logRejection(app.workspace.openLinkText(targetPath, sourcePath, false), "open note");
    return true;
}

/**
 * The link to the note at `notePath` as Obsidian would write it in the note at
 * `sourcePath`: a `[[wikilink]]` or a `[markdown](link.md)`, with the path form
 * the user chose (obsidian-host-integration spec §8). Returns null when the
 * path is not a file.
 */
export function resolveNoteLink(
    app: App,
    notePath: string,
    sourcePath: string
): string | null {
    const file = app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return null;
    return app.fileManager.generateMarkdownLink(file, sourcePath);
}

/**
 * Insert a link to the given note path at the target editor's cursor
 * (see getTargetMarkdownView), followed by a single space so successive inserts
 * are space-separated. Returns false (caller surfaces a Notice) when there is
 * no markdown editor to insert into, including a note shown in reading view:
 * its hidden editor still accepts text at a cursor the user cannot see.
 */
export function insertLinkForNote(app: App, notePath: string): boolean {
    const view = getTargetMarkdownView(app.workspace);
    if (!view?.editor || view.getMode() !== "source") return false;

    const sourcePath = view.file?.path ?? "";
    const link = resolveNoteLink(app, notePath, sourcePath);
    if (!link) return false;

    view.editor.replaceSelection(`${link} `);
    return true;
}

export interface SearchKeyEvent {
    key: string;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    preventDefault: () => void;
}

export interface SearchKeyContext {
    resultCount: number;
    moveSelection: (delta: number) => void;
    open: (pane: PaneType | boolean) => void;
    insertLink: () => void;
    createNote: () => void;
    close: () => void;
}

/** Alt alone inserts a link; with Cmd/Ctrl it belongs to "open to the side" and "open in a window". */
export function openOrInsert(
    e: Omit<SearchKeyEvent, "key" | "preventDefault">,
    { open, insertLink }: Pick<SearchKeyContext, "open" | "insertLink">
): void {
    const pane = paneFor(e);
    if (e.altKey && pane !== "split" && pane !== "window") insertLink();
    else open(pane);
}

export function handleSemanticSearchKey(e: SearchKeyEvent, ctx: SearchKeyContext): void {
    switch (e.key) {
        case "ArrowDown":
            e.preventDefault();
            ctx.moveSelection(1);
            break;
        case "ArrowUp":
            e.preventDefault();
            ctx.moveSelection(-1);
            break;
        case "Enter":
            e.preventDefault();
            if (e.shiftKey && paneFor(e) !== "window") {
                ctx.createNote();
                break;
            }
            if (ctx.resultCount > 0) openOrInsert(e, ctx);
            break;
        case "Escape":
            e.preventDefault();
            ctx.close();
            break;
    }
}
