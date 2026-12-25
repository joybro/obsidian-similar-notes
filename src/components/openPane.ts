import { Keymap, Platform, type PaneType } from "obsidian";

const host = Platform as typeof Platform & { canSplit?: boolean; canPopoutWindow?: boolean };

export const canSplit = () => host.canSplit ?? !Platform.isPhone;
export const canOpenWindow = () => host.canPopoutWindow ?? (Platform.isDesktopApp && Platform.isDesktop);

type Modifiers = Pick<MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/**
 * Where a click or key press on a result opens the note, the same as on
 * Obsidian's own links (obsidian-host-integration spec §9).
 */
export function paneFor(evt: Modifiers): PaneType | boolean {
    // Obsidian reads Cmd on macOS and Ctrl elsewhere. The results have always
    // taken either one for a new tab, so the other key keeps doing that.
    return Keymap.isModEvent(evt as MouseEvent) || evt.ctrlKey || evt.metaKey;
}

/** Row props for a middle click, which the browser does not report as a `click`. */
export const middleClickProps = (open: (e: React.MouseEvent) => void) => ({
    // On Windows a middle press would start scrolling with the pointer.
    onMouseDown: (e: React.MouseEvent) => {
        if (e.button === 1) e.preventDefault();
    },
    onAuxClick: (e: React.MouseEvent) => {
        if (e.button === 1) open(e);
    },
});
