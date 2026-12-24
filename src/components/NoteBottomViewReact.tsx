import type { MarkdownView, TFile, Workspace } from "obsidian";
import { useEffect, useState } from "react";
import type { Observable } from "rxjs";
import type { RowRefresh } from "@/application/similarNoteResults";
import { useAddNoteLink } from "./noteLinkAction";
import {
    type SavedExpandMode,
    SidebarToolbar,
    useRowExpansion,
} from "./SidebarToolbar";
import { openPluginSettings } from "./openPluginSettings";
import {
    type EmptyReason,
    emptyStateText,
    isFailureReason,
    offersOpenSettings,
} from "./emptyStateText";
import { SimilarNotesHeader } from "./SimilarNotesHeader";
import {
    type NoteDisplayMode,
    type ResultRowHandlers,
    SearchResult,
    type SimilarNoteEntry,
} from "./SearchResultRow";
import { useResultRowHandlers } from "./resultRowHandlers";

export { type EmptyReason, emptyStateText, type SimilarNoteEntry };

export interface NoteBottomViewModel {
    currentFile: TFile | null;
    similarNoteEntries: SimilarNoteEntry[];
    showLinkButton: boolean;
    emptyReason?: EmptyReason;
    noteDisplayMode: NoteDisplayMode;
    sidebarResultCount: number;
    bottomResultCount: number;
}


export type ViewType = "sidebar" | "bottom";

interface NoteBottomViewProps {
    workspace: Workspace;
    vaultName: string;
    leaf: MarkdownView;
    bottomViewModelSubject$: Observable<NoteBottomViewModel>;
    /**
     * Lower panels only: a pane beside the active one gets no view model of
     * its own, but its rows must still follow renames, deletions and links.
     */
    rowChanges$?: Observable<RowRefresh>;
    viewType: ViewType;
    /**
     * Sidebar only: open the semantic search modal. `onDismissed` runs when
     * the modal is closed without opening a note (e.g. Esc).
     */
    onOpenSemanticSearch?: (onDismissed: () => void) => void;
    /** Sidebar only: the saved expand-all mode; without it the mode lives in the view. */
    savedExpandMode?: SavedExpandMode;
}

const EmptyResults = ({
    emptyReason,
    onOpenSettings,
}: {
    emptyReason?: EmptyReason;
    onOpenSettings: () => void;
}) => (
    <div className="search-result-container">
        <div
            className={
                // A confirmed failure that won't clear by itself reads red;
                // fixed guidance and self-resolving states stay grey.
                isFailureReason(emptyReason)
                    ? "search-empty-state is-error"
                    : "search-empty-state"
            }
        >
            {emptyStateText(emptyReason)}
        </div>
        {offersOpenSettings(emptyReason) && (
            // The only way past these lines is in Settings, outside the
            // panel, so they get a button, not just words
            // (panel-empty-states spec).
            <div className="search-empty-state-action">
                <button type="button" onClick={onOpenSettings}>
                    Open settings
                </button>
            </div>
        )}
    </div>
);

const SearchResultsContainer = ({
    similarNotes,
    emptyReason,
    handlers,
    noteDisplayMode,
    isRowCollapsed,
    onToggleRow,
    onOpenSettings,
}: {
    similarNotes: SimilarNoteEntry[];
    emptyReason?: EmptyReason;
    handlers: ResultRowHandlers;
    noteDisplayMode: NoteDisplayMode;
    isRowCollapsed: (path: string) => boolean;
    onToggleRow: (path: string) => void;
    onOpenSettings: () => void;
}) => {
    if (similarNotes.length === 0) {
        return <EmptyResults emptyReason={emptyReason} onOpenSettings={onOpenSettings} />;
    }

    return (
        <div className="search-result-container">
            <div className="search-results-children">
                {similarNotes.map((note) => (
                    <SearchResult
                        key={note.file.path}
                        note={note}
                        handlers={handlers}
                        noteDisplayMode={noteDisplayMode}
                        allSimilarNotes={similarNotes}
                        isCollapsed={isRowCollapsed(note.file.path)}
                        onToggleCollapse={onToggleRow}
                    />
                ))}
            </div>
        </div>
    );
};

/**
 * Follows the view model stream, keeping only models addressed to this
 * leaf's note cut to this view's result count, and the per-row expansion.
 */
const useNoteViewModel = (
    workspace: Workspace,
    leaf: MarkdownView,
    bottomViewModelSubject$: Observable<NoteBottomViewModel>,
    viewType: ViewType,
    savedExpandMode: SavedExpandMode | undefined,
    rowChanges$: Observable<RowRefresh> | undefined
) => {
    // Every row found, so that the next one takes the place of a deleted one.
    const [foundNotes, setFoundNotes] = useState<SimilarNoteEntry[]>([]);
    const [limit, setLimit] = useState(0);
    const [sourceFile, setSourceFile] = useState<TFile | null>(null);
    // Other split panes are not searched until selected. Do not promise a
    // search there until a model addressed to this note actually arrives, and
    // do not keep the rows of the note a pane beside the active one showed
    // before: no search is coming to replace them.
    const hasNoteModel =
        sourceFile !== null &&
        (sourceFile === leaf.file || workspace.getActiveFile() === leaf.file);
    const similarNotes = foundNotes.slice(0, limit);
    // Until the first result for this view's note arrives nothing has been
    // searched, so the empty line says "looking", not "none found".
    const [emptyReason, setEmptyReason] = useState<EmptyReason | undefined>({
        kind: "loading",
    });
    const [showLinkButton, setShowLinkButton] = useState(false);
    const [noteDisplayMode, setNoteDisplayMode] = useState<NoteDisplayMode>("title");
    const rows = useRowExpansion(
        similarNotes.map((note) => note.file.path),
        savedExpandMode
    );
    const { noteSourceNote } = rows;

    useEffect(() => {
        const sub = bottomViewModelSubject$.subscribe((model: NoteBottomViewModel) => {
            if (leaf.file !== model.currentFile) {
                return;
            }

            setLimit(viewType === "sidebar" ? model.sidebarResultCount : model.bottomResultCount);
            setSourceFile(model.currentFile);
            setShowLinkButton(model.showLinkButton);
            noteSourceNote(model.currentFile?.path ?? null);
            setFoundNotes(model.similarNoteEntries);
            setEmptyReason(model.emptyReason);
            setNoteDisplayMode(model.noteDisplayMode);
        });
        return () => sub.unsubscribe();
    }, [bottomViewModelSubject$, leaf.file, viewType, noteSourceNote]);

    useEffect(() => {
        const sub = rowChanges$?.subscribe((refresh) => setFoundNotes((rows) => refresh(rows, sourceFile?.path)));
        return () => sub?.unsubscribe();
    }, [rowChanges$, sourceFile]);

    return {
        similarNotes,
        setFoundNotes,
        hasNoteModel,
        emptyReason,
        sourceFile,
        showLinkButton,
        noteDisplayMode,
        rows,
    };
};

// Main Component
const NoteBottomViewReact: React.FC<NoteBottomViewProps> = ({
    workspace,
    vaultName,
    leaf,
    bottomViewModelSubject$,
    rowChanges$,
    viewType,
    onOpenSemanticSearch,
    savedExpandMode,
}) => {
    const [collapsed, setCollapsed] = useState(false);
    const view = useNoteViewModel(
        workspace, leaf, bottomViewModelSubject$, viewType, savedExpandMode, rowChanges$
    );
    const { similarNotes, setFoundNotes, showLinkButton, rows } = view;
    const rowHandlers = useResultRowHandlers(workspace, vaultName);

    const handleAddLink = useAddNoteLink({
        leaf,
        workspace,
        viewType,
        sourceFile: view.sourceFile,
        markLinked: (target) => setFoundNotes((notes) =>
            notes.map((note) =>
                note.file.path === target.path ? { ...note, isLinked: true } : note
            )
        ),
    });

    return (
        <>
            {viewType === "sidebar" ? (
                <SidebarToolbar
                    showExpandButton={similarNotes.length > 0 && !collapsed}
                    anyRowExpanded={rows.anyRowExpanded}
                    onToggleAllRows={rows.toggleAllRows}
                    onOpenSemanticSearch={onOpenSemanticSearch}
                />
            ) : (
                <div className="nav-header" />
            )}
            <div className={showLinkButton ? "similar-notes-pane has-link-button" : "similar-notes-pane"}>
                <SimilarNotesHeader
                    collapsed={collapsed}
                    onToggleCollapse={() => setCollapsed(!collapsed)}
                />
                {!collapsed && (viewType !== "bottom" || view.hasNoteModel) && (
                    <SearchResultsContainer
                        similarNotes={similarNotes}
                        emptyReason={view.emptyReason}
                        handlers={{
                            ...rowHandlers,
                            onAddLink: showLinkButton ? handleAddLink : undefined,
                        }}
                        noteDisplayMode={view.noteDisplayMode}
                        isRowCollapsed={rows.isRowCollapsed}
                        onToggleRow={rows.toggleRow}
                        onOpenSettings={() => openPluginSettings(leaf.app)}
                    />
                )}
            </div>
        </>
    );
};

export default NoteBottomViewReact;
