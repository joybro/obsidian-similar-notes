import type { App, MarkdownView, TFile, Workspace } from "obsidian";
import { Notice } from "obsidian";
import { useEffect, useRef } from "react";
import { gapBeforeLinkAtEnd } from "@/utils/linkAtEnd";
import { logRejection } from "@/utils/logRejection";
import { getTargetEditor } from "@/utils/viewUtils";

/**
 * How long a list must have been on screen before its Link buttons write.
 * Shorter than anyone needs to read a row, longer than one press.
 */
const LIST_SETTLE_MS = 1000;

/** Obsidian saves an edited note within 2 seconds and then reads its links. */
const LINK_READ_MS = 5000;

/**
 * Append a link to `target` at the end of `source`.
 *
 * When `source` is open in an editor in source mode (including Live Preview),
 * the link goes through the editor so unsaved edits are kept. Otherwise the
 * file is rewritten with `vault.process`.
 */
export async function appendNoteLink(
    app: App,
    workspace: Workspace,
    preferredView: MarkdownView | null,
    source: TFile,
    target: TFile
): Promise<void> {
    const link = app.fileManager.generateMarkdownLink(target, source.path);
    // From the sidebar there is no preferred view, and the click has made the
    // sidebar the active leaf: look for the note's editor in the main area.
    const open = preferredView
        ? preferredView.getMode() === "source" ? preferredView : null
        : getTargetEditor(workspace);

    if (open?.file === source) {
        const { editor } = open;
        const lastLine = editor.lastLine();
        const line = editor.getLine(lastLine);
        editor.replaceRange(`${gapBeforeLinkAtEnd(editor.getValue())}${link}\n`, {
            line: lastLine,
            ch: line.length,
        });
        return;
    }

    await app.vault.process(source, (content) =>
        `${content}${gapBeforeLinkAtEnd(content)}${link}\n`
    );
}

interface UseAddNoteLinkOptions {
    leaf: MarkdownView;
    workspace: Workspace;
    viewType: "sidebar" | "bottom";
    /** The note the current results were computed for. */
    sourceFile: TFile | null;
    /** Called while the same note is still shown: after the link is written, and when it turns out to be gone again. */
    markLinked: (target: TFile, linked: boolean) => void;
}

/**
 * Click handler for a result's Link button. Refuses to write when the results
 * are stale (the view moved to another note) or have only just replaced the
 * rows of another note, and ignores repeated clicks while the same link is
 * still being written.
 */
export function useAddNoteLink({
    leaf,
    workspace,
    viewType,
    sourceFile,
    markLinked,
}: UseAddNoteLinkOptions): (target: TFile) => void {
    const pendingLinksRef = useRef(new Set<string>());
    const shownSourceRef = useRef<TFile | null>(null);
    const listReplacedAtRef = useRef(-Infinity);
    const checksRef = useRef(new Set<number>());

    useEffect(() => {
        const checks = checksRef.current;
        return () => checks.forEach((check) => window.clearTimeout(check));
    }, []);

    // A link undone before the note was saved never reached Obsidian's link
    // records, so no event comes to take the "linked" tag back.
    const checkLater = (source: TFile, target: TFile) => {
        const check = window.setTimeout(() => {
            checksRef.current.delete(check);
            const links = leaf.app.metadataCache.resolvedLinks[source.path];
            if (leaf.file === source && !links?.[target.path]) markLinked(target, false);
        }, LINK_READ_MS);
        checksRef.current.add(check);
    };

    // A press can change the list under the pointer: on the sidebar, while the
    // note in use is in its own window, it brings the main window forward, the
    // sidebar goes back to the note there, and the same press lands on whatever
    // row took the place of the one aimed at.
    useEffect(() => {
        if (shownSourceRef.current && sourceFile !== shownSourceRef.current) {
            listReplacedAtRef.current = performance.now();
        }
        shownSourceRef.current = sourceFile;
    }, [sourceFile]);

    const addLink = async (target: TFile) => {
        const source = sourceFile;
        const justReplaced = performance.now() - listReplacedAtRef.current < LIST_SETTLE_MS;
        if (!source || leaf.file !== source || justReplaced) {
            new Notice("The current note has changed. Wait for similar notes to refresh.");
            return;
        }
        const key = `${source.path}\0${target.path}`;
        if (pendingLinksRef.current.has(key)) return;
        pendingLinksRef.current.add(key);

        try {
            await appendNoteLink(
                leaf.app,
                workspace,
                viewType === "bottom" ? leaf : null,
                source,
                target
            );
            if (leaf.file === source) markLinked(target, true);
            checkLater(source, target);
        } catch (error) {
            console.error("Failed to add a similar note link", error);
            new Notice("Could not add the link to the current note.");
        } finally {
            pendingLinksRef.current.delete(key);
        }
    };

    return (target: TFile) => {
        logRejection(addLink(target), "add similar note link");
    };
}

export const AddLinkButton = ({
    title,
    onClick,
}: {
    title: string;
    onClick: () => void;
}) => (
    <button
        type="button"
        className="similar-notes-add-link"
        aria-label={`Add link to ${title} at the end of this note`}
        title="Add link at the end of this note"
        onClick={(e) => {
            e.stopPropagation();
            onClick();
        }}
    >
        Link
    </button>
);
