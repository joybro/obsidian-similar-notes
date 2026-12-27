import type { App, Editor, MarkdownFileInfo, MarkdownView, TFile, Workspace } from "obsidian";
import { MarkdownView as MarkdownViewClass } from "obsidian";

/**
 * The markdown editor the user is working in: the active markdown view, or
 * else the most recently used leaf in the main area when that is a markdown
 * view. The fallback matters for anything triggered from the sidebar: a click
 * inside a sidebar leaf makes that leaf active (Obsidian sets the active leaf
 * on pointerdown and focusin), while the note the user was writing in stays
 * open, with its cursor, in the main area.
 */
export function getTargetMarkdownView(workspace: Workspace): MarkdownView | null {
    const active = workspace.getActiveViewOfType(MarkdownViewClass);
    if (active) return active;
    const recent = workspace.getMostRecentLeaf()?.view;
    return recent instanceof MarkdownViewClass ? recent : null;
}

/** The canvas card the user went to last, until something else is opened. */
const lastCards = new WeakMap<Workspace, MarkdownFileInfo>();

/**
 * Call on every file-open. A note shown as a card on a canvas is no markdown
 * view: Obsidian reports it as the active editor, and only until the user
 * presses something in a sidebar, which it tells nobody about.
 */
export function rememberCard(workspace: Workspace): void {
    const active = workspace.activeEditor;
    if (active?.file && !(active instanceof MarkdownViewClass)) lastCards.set(workspace, active);
    else lastCards.delete(workspace);
}

/** An editor whose canvas was closed still takes text, and drops it. */
const isOnScreen = (card: MarkdownFileInfo): boolean => {
    const element = (card as MarkdownFileInfo & { containerEl?: HTMLElement }).containerEl;
    // The card's editor is in an iframe: there an element stays connected to its document when the frame goes.
    return !element || (element.isConnected && element.ownerDocument.defaultView !== null);
};

function getTargetCard(workspace: Workspace): MarkdownFileInfo | null {
    const card = lastCards.get(workspace);
    return card && isOnScreen(card) ? card : null;
}

/**
 * The note the user is working in: in the target markdown view, or else in a
 * canvas card, or in the view of another plugin (a board, a drawing).
 */
export function getTargetFile(workspace: Workspace): TFile | null {
    const target = getTargetMarkdownView(workspace) ?? getTargetCard(workspace);
    if (target) return target.file;
    const active = workspace.getActiveFile();
    return active?.extension === "md" ? active : null;
}

/**
 * Whether a link may be put at the end of that note. Not in the view of another
 * plugin: such a file can end with data of that plugin, not with text.
 */
export const canEndWithLink = (workspace: Workspace): boolean =>
    (getTargetMarkdownView(workspace) ?? getTargetCard(workspace)) !== null;

/** Whether the sidebar shows the list of this note, also while the sidebar itself has focus. */
export const isNoteInUse = (workspace: Workspace, path: string): boolean =>
    workspace.getActiveFile()?.path === path || getTargetCard(workspace)?.file?.path === path;

/**
 * The editor of that note, or null when it is only being read: the hidden
 * editor of a reading view still accepts text at a cursor the user cannot see.
 */
export function getTargetEditor(workspace: Workspace): { file: TFile | null; editor: Editor } | null {
    const view = getTargetMarkdownView(workspace);
    if (view) return view.editor && view.getMode() === "source" ? { file: view.file, editor: view.editor } : null;
    const card = getTargetCard(workspace);
    return card?.editor ? { file: card.file, editor: card.editor } : null;
}

/**
 * Creates a mock MarkdownView that tracks the note the user is working in
 * (see getTargetFile), so a sidebar view keeps following the note
 * even while the sidebar itself has focus.
 */
export function createActiveFileMockView(app: App): MarkdownView {
    return {
        get file() {
            return getTargetFile(app.workspace);
        },
        app: app,
    } as MarkdownView;
}
