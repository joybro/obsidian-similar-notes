import type { HoverParent, PaneType, TFile, Workspace } from "obsidian";
import { Menu, Platform } from "obsidian";
import { useRef } from "react";
import { findPassage } from "@/utils/findPassage";
import { logRejection } from "@/utils/logRejection";
import { triggerHoverLink } from "./hoverLinkPreview";
import { paneFor } from "./openPane";
import type { ResultRowHandlers } from "./SearchResultRow";

const openNote = (workspace: Workspace, file: TFile, pane: PaneType | boolean) => {
    logRejection(workspace.openLinkText(file.path, "", pane), "open note");
};

/**
 * Opens the note at the passage, the way a click on a match in Obsidian's own
 * search does: the place comes into view and the passage lights up. A passage
 * that is no longer in the note opens the note at its top.
 */
const openNoteAt = async (workspace: Workspace, file: TFile, passage: string, pane: PaneType | boolean) => {
    const content = await file.vault.cachedRead(file).catch(() => "");
    const range = findPassage(content, passage);
    const at = range && { eState: { match: { content, matches: [range] } } };
    await workspace.openLinkText(file.path, "", pane, at ?? undefined);
};

/**
 * The obsidian://open link for a note. Both values are percent-encoded: a
 * raw "&" or "#" in a note path would end the file parameter early, and a
 * raw space would split the link when it is pasted into a note.
 */
export const obsidianOpenUrl = (vaultName: string, path: string): string =>
    `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(path)}`;

const showNoteContextMenu = (
    workspace: Workspace,
    vaultName: string,
    e: React.MouseEvent,
    file: TFile
) => {
    e.preventDefault();
    const menu = new Menu();
    menu.addItem((item) =>
        item.setTitle("Open link").onClick(() => {
            openNote(workspace, file, false);
        })
    );
    menu.addItem((item) =>
        item.setTitle("Open in new tab").onClick(() => {
            openNote(workspace, file, true);
        })
    );
    const host = Platform as typeof Platform & { canSplit?: boolean; canPopoutWindow?: boolean };
    if (host.canSplit ?? !host.isPhone) {
        menu.addItem(item => item.setTitle("Open to the right").onClick(() => openNote(workspace, file, "split")));
    }
    if (host.canPopoutWindow ?? (host.isDesktopApp && host.isDesktop)) {
        menu.addItem(item => item.setTitle("Open in new window").onClick(() => openNote(workspace, file, "window")));
    }
    menu.addSeparator();
    menu.addItem((item) =>
        item.setTitle("Copy Obsidian URL").onClick(() => {
            const uri = obsidianOpenUrl(vaultName, file.path);
            logRejection(navigator.clipboard.writeText(uri), "copy Obsidian URL");
        })
    );
    menu.showAtMouseEvent(e.nativeEvent);
};

/**
 * Click, hover and context-menu handlers for the result rows. The Link
 * button handler is added by the view, since it depends on view state.
 */
export const useResultRowHandlers = (
    workspace: Workspace,
    vaultName: string
): Omit<ResultRowHandlers, "onAddLink"> => {
    // Page Preview only reads/writes `.hoverPopover` on the parent, so a plain
    // stable object is a sufficient HoverParent for this React component.
    const hoverParentRef = useRef<HoverParent>({ hoverPopover: null });

    return {
        onNoteClick: (e, file) => {
            e.preventDefault();
            openNote(workspace, file, paneFor(e.nativeEvent));
        },
        onPassageClick: (e, file, passage) => {
            e.preventDefault();
            logRejection(openNoteAt(workspace, file, passage, paneFor(e.nativeEvent)), "open note");
        },
        onNoteHover: (e, file) => {
            triggerHoverLink(
                workspace,
                e.nativeEvent,
                hoverParentRef.current,
                e.currentTarget as HTMLElement,
                file.path
            );
        },
        onContextMenu: (e, file) => showNoteContextMenu(workspace, vaultName, e, file),
    };
};
