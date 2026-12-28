import { getNoteDisplayText } from "@/utils/displayUtils";
import type { TFile } from "obsidian";
import { useLayoutEffect, useState } from "react";
import { AddLinkButton } from "./noteLinkAction";
import { middleClickProps } from "./openPane";

export interface SimilarNoteEntry {
    file: TFile;
    title: string;
    similarity: number;
    preview: string;
    sourceChunk?: string;
    isLinked: boolean;
}

export type NoteDisplayMode = "title" | "path" | "smart";

/** Handlers a result row needs from the view that owns it. */
export interface ResultRowHandlers {
    onNoteClick: (e: React.MouseEvent, file: TFile) => void;
    /** A press on the similar passage shown under an expanded row. */
    onPassageClick: (e: React.MouseEvent, file: TFile, passage: string) => void;
    onNoteHover: (e: React.MouseEvent, file: TFile) => void;
    onContextMenu: (e: React.MouseEvent, file: TFile) => void;
    /** Present only when the Link button setting is on. */
    onAddLink?: (file: TFile) => void;
}

// Animation duration (must match the value in styles.css)
const ANIMATION_DURATION_MS = 200;

const SearchResultPreview = ({
    preview,
    onPreviewClick,
    sourceChunk,
    isOpen,
}: {
    preview: string;
    onPreviewClick: (e: React.MouseEvent) => void;
    sourceChunk?: string;
    isOpen: boolean;
}) => {
    // CSS-only animation approach, no need for React Transition Group
    return (
        <div
            className={`search-result-file-matches ${
                !isOpen ? "is-collapsed" : ""
            }`}
        >
            <div
                className="search-result-file-match tappable"
                onClick={onPreviewClick}
                {...middleClickProps(onPreviewClick)}
                onKeyDown={undefined}
            >
                {preview}
            </div>
            {sourceChunk && (
                <div className="search-result-file-match similar-notes-source-chunk">
                    <div style={{ fontWeight: "bold", textAlign: "center" }}>
                        Source
                    </div>
                    <div style={{ textAlign: "left" }}>{sourceChunk}</div>
                </div>
            )}
        </div>
    );
};

/**
 * Keeps the preview in the DOM while it animates closed, and renders it
 * collapsed for one short frame before animating it open.
 */
const usePreviewAnimation = (isCollapsed: boolean) => {
    // Separate state to control whether the component is rendered in the DOM
    const [shouldRender, setShouldRender] = useState(false);
    // Additional state for animation when expanding
    const [isAnimating, setIsAnimating] = useState(false);

    // Using useLayoutEffect to synchronize animation states before paint
    // This pattern is intentional for animation synchronization
    useLayoutEffect(() => {
        if (isCollapsed) {
            // When collapsing: Start the animation
            // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- animation state must flip in the same layout pass
            setIsAnimating(true);

            // Remove from DOM after animation completes
            const timer = window.setTimeout(() => {
                setShouldRender(false);
                setIsAnimating(false);
            }, ANIMATION_DURATION_MS);
            return () => window.clearTimeout(timer);
        }
        // When expanding:
        // 1. First render in collapsed state
        // eslint-disable-next-line @eslint-react/set-state-in-effect -- animation state must flip in the same layout pass
        setShouldRender(true);
        // eslint-disable-next-line @eslint-react/set-state-in-effect -- animation state must flip in the same layout pass
        setIsAnimating(true);

        // 2. Start animation in the next frame
        const timer = window.setTimeout(() => {
            setIsAnimating(false);
        }, 20); // Short delay to ensure browser has time to render the collapsed state
        return () => window.clearTimeout(timer);
    }, [isCollapsed]);

    return { shouldRender, isAnimating };
};

const CollapseIcon = ({
    isCollapsed,
    onClick,
}: {
    isCollapsed: boolean;
    onClick: (e: React.MouseEvent) => void;
}) => (
    <div
        className={
            isCollapsed
                ? "tree-item-icon collapse-icon is-collapsed"
                : "tree-item-icon collapse-icon"
        }
        onKeyDown={undefined}
        onClick={onClick}
    >
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="svg-icon right-triangle"
        >
            <title>collapse-icon</title>
            <path d="M3 8L12 17L21 8" />
        </svg>
    </div>
);

const ResultTitle = ({
    note,
    noteDisplayMode,
    allSimilarNotes,
}: {
    note: SimilarNoteEntry;
    noteDisplayMode: NoteDisplayMode;
    allSimilarNotes: SimilarNoteEntry[];
}) => (
    <div className="tree-item-inner" title={note.file.path}>
        {note.isLinked && (
            <span
                className="similar-notes-linked-tag"
                aria-label="Already linked"
                title="Already linked"
            >
                linked
            </span>
        )}
        {getNoteDisplayText(
            note.file,
            note.title,
            { noteDisplayMode },
            allSimilarNotes.map((entry) => entry.title)
        )}
    </div>
);

const ResultFlair = ({
    note,
    onAddLink,
}: {
    note: SimilarNoteEntry;
    onAddLink?: (file: TFile) => void;
}) => {
    const showLink = onAddLink !== undefined && !note.isLinked;
    return (
        <div className={`tree-item-flair-outer${showLink ? " similar-notes-result-actions" : ""}`}>
            {onAddLink && !note.isLinked && (
                <AddLinkButton title={note.title} onClick={() => onAddLink(note.file)} />
            )}
            <div className="tree-item-flair">
                {note.similarity.toFixed(2)}
            </div>
        </div>
    );
};

const startNoteDrag = (e: React.DragEvent, file: TFile) => {
    // Set full path (with .md) so the drop handler can resolve the file
    // and write the link the way the user's link settings ask for
    const linkText = `[[${file.path}]]`;
    e.dataTransfer.setData("text/plain", linkText);
    e.dataTransfer.setData("text/html", `<a href="${file.path}">${linkText}</a>`);

    e.dataTransfer.effectAllowed = "all";
};

export const SearchResult = ({
    note,
    handlers,
    noteDisplayMode,
    allSimilarNotes,
    isCollapsed,
    onToggleCollapse,
}: {
    note: SimilarNoteEntry;
    handlers: ResultRowHandlers;
    noteDisplayMode: NoteDisplayMode;
    allSimilarNotes: SimilarNoteEntry[];
    isCollapsed: boolean;
    onToggleCollapse: (path: string) => void;
}) => {
    const { shouldRender, isAnimating } = usePreviewAnimation(isCollapsed);

    const toggleCollapse = (e: React.MouseEvent) => {
        e.stopPropagation();
        onToggleCollapse(note.file.path);
    };

    return (
        <div
            className={
                isCollapsed
                    ? "tree-item search-result is-collapsed"
                    : "tree-item search-result"
            }
        >
            <div
                className="tree-item-self search-result-file-title is-clickable"
                draggable="true"
                onDragStart={(e) => startNoteDrag(e, note.file)}
                onClick={(e) => handlers.onNoteClick(e, note.file)}
                {...middleClickProps((e) => handlers.onNoteClick(e, note.file))}
                onMouseOver={(e) => handlers.onNoteHover(e, note.file)}
                onKeyDown={undefined}
                onContextMenu={(e) => handlers.onContextMenu(e, note.file)}
            >
                <CollapseIcon isCollapsed={isCollapsed} onClick={toggleCollapse} />
                <ResultTitle
                    note={note}
                    noteDisplayMode={noteDisplayMode}
                    allSimilarNotes={allSimilarNotes}
                />
                <ResultFlair note={note} onAddLink={handlers.onAddLink} />
            </div>
            {shouldRender && (
                <SearchResultPreview
                    preview={note.preview}
                    onPreviewClick={(e) => handlers.onPassageClick(e, note.file, note.preview)}
                    sourceChunk={note.sourceChunk}
                    isOpen={!isAnimating}
                />
            )}
        </div>
    );
};
