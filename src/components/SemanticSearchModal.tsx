import { getNoteDisplayText } from "@/utils/displayUtils";
import { propertyTitle } from "@/utils/propertyTitle";
import type { App, PaneType } from "obsidian";
import { Modal, Notice, Platform, TFile } from "obsidian";
import { useCallback, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchService } from "@/domain/service/TextSearchService";
import {
    createNoteFromQuery,
    handleSemanticSearchKey,
    insertLinkForNote,
    openOrInsert,
} from "./semanticSearchActions";
import { middleClickProps } from "./openPane";
import { logRejection } from "@/utils/logRejection";
import { MIN_SEARCH_LENGTH, useSemanticSearch } from "./useSemanticSearch";

// Platform-specific modifier keys
const isMac = Platform.isMacOS;
const MOD_KEY = isMac ? "\u2318" : "Ctrl";
const ALT_KEY = isMac ? "\u2325" : "Alt";

const SearchInstructions: React.FC = () => (
    <div className="prompt-instructions">
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">↑↓</span>
            <span>to navigate</span>
        </div>
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">↵</span>
            <span>to open</span>
        </div>
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">{MOD_KEY} ↵</span>
            <span>to open in new tab</span>
        </div>
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">shift ↵</span>
            <span>to create note</span>
        </div>
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">{ALT_KEY} ↵</span>
            <span>to insert as link</span>
        </div>
        <div className="prompt-instruction">
            <span className="prompt-instruction-command">esc</span>
            <span>to dismiss</span>
        </div>
    </div>
);

/** The row's title: the title property's value, else the indexed title. */
function rowTitle(app: App, file: TFile | null, indexed: string, titleProperty: string): string {
    if (!file) return indexed;
    return propertyTitle(app.metadataCache.getFileCache(file)?.frontmatter, titleProperty) ?? indexed;
}

interface SearchResultItemProps {
    note: SimilarNote;
    file: TFile | null;
    isSelected: boolean;
    noteDisplayMode: "title" | "path" | "smart";
    /** The titles of all rows, for smart display names. */
    shownTitles: string[];
    /** Row title: the title property's value, else the indexed title. */
    title: string;
    onSelect: () => void;
    onOpen: (pane: PaneType | boolean) => void;
    onInsertLink: () => void;
}

const SearchResultItem: React.FC<SearchResultItemProps> = ({
    note,
    file,
    isSelected,
    noteDisplayMode,
    shownTitles,
    title,
    onSelect,
    onOpen,
    onInsertLink,
}) => {
    const itemRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (isSelected && itemRef.current) {
            itemRef.current.scrollIntoView({ block: "nearest" });
        }
    }, [isSelected]);

    const handleClick = (e: React.MouseEvent) => {
        e.preventDefault();
        openOrInsert(e.nativeEvent, { open: onOpen, insertLink: onInsertLink });
    };

    const displayText = file
        ? getNoteDisplayText(file, title, { noteDisplayMode }, shownTitles)
        : title;

    return (
        <div
            ref={itemRef}
            className={`suggestion-item mod-complex ${isSelected ? "is-selected" : ""}`}
            onClick={handleClick}
            {...middleClickProps(handleClick)}
            // Not onMouseEnter: that also comes when the results are drawn or
            // scrolled under a mouse nobody moved, and Enter would open that row.
            onMouseMove={onSelect}
        >
            <div className="suggestion-content">
                <div className="suggestion-title">{displayText}</div>
            </div>
            <div className="suggestion-aux">
                <span className="suggestion-flair semantic-search-score">
                    {note.similarity.toFixed(2)}
                </span>
            </div>
        </div>
    );
};

interface SemanticSearchContentProps {
    app: App;
    textSearchService: TextSearchService;
    noteDisplayMode: "title" | "path" | "smart";
    /** Frontmatter property shown instead of the file name; empty = file name. */
    titleProperty: string;
    /** Close after opening a note or creating one. */
    onClose: () => void;
    /** Close without acting (Esc). */
    onDismiss: () => void;
}

interface ResultRow {
    note: SimilarNote;
    /** Null when the note no longer exists as a file. */
    file: TFile | null;
    title: string;
}

// The results with the file and title each row shows.
function resultRows(app: App, results: SimilarNote[], titleProperty: string): ResultRow[] {
    return results.map((note) => {
        const found = app.vault.getAbstractFileByPath(note.path);
        const file = found instanceof TFile ? found : null;
        return { note, file, title: rowTitle(app, file, note.title, titleProperty) };
    });
}

// Result actions of the search modal: open, insert a link, create a note.
function useSearchActions(
    app: App,
    results: SimilarNote[],
    query: string,
    onClose: () => void
) {
    const openNote = useCallback(
        (index: number, pane: PaneType | boolean) => {
            const note = results[index];
            if (!note) return;

            logRejection(app.workspace.openLinkText(note.path, "", pane), "open note");
            onClose();
        },
        [results, app.workspace, onClose]
    );

    const insertLink = useCallback(
        (index: number) => {
            const note = results[index];
            if (!note) return;
            const inserted = insertLinkForNote(app, note.path);
            if (!inserted) {
                new Notice(
                    "Similar Notes: open a note in edit mode to insert a link"
                );
            }
            // Intentionally do NOT close the modal — allow inserting several links.
        },
        [results, app]
    );

    const createNote = useCallback(async () => {
        const created = await createNoteFromQuery(app, query);
        if (created) onClose();
    }, [app, query, onClose]);

    return { openNote, insertLink, createNote };
}

function clampSelection(next: number, resultCount: number): number {
    if (next < 0) return 0;
    if (next > resultCount - 1) return resultCount - 1;
    return next;
}

// The line shown instead of results: query too short, or searched with no match.
function SearchEmptyState({
    query,
    isSearching,
    searchedQuery,
    resultCount,
}: {
    query: string;
    isSearching: boolean;
    searchedQuery: string | null;
    resultCount: number;
}) {
    if (query.length > 0 && query.length < MIN_SEARCH_LENGTH) {
        return (
            <div className="prompt-empty-state">
                Type at least {MIN_SEARCH_LENGTH} characters to search
            </div>
        );
    }
    if (
        query.length >= MIN_SEARCH_LENGTH &&
        !isSearching &&
        searchedQuery === query &&
        resultCount === 0
    ) {
        return <div className="prompt-empty-state">No similar notes found</div>;
    }
    return null;
}

const SemanticSearchContent: React.FC<SemanticSearchContentProps> = ({
    app,
    textSearchService,
    noteDisplayMode,
    titleProperty,
    onClose,
    onDismiss,
}) => {
    const { query, setQuery, results, selectedIndex, setSelectedIndex, isSearching, searchedQuery, tokenWarning } =
        useSemanticSearch(app, textSearchService);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    const rows = resultRows(app, results, titleProperty);
    const shownTitles = rows.map((row) => row.title);

    const { openNote, insertLink, createNote } = useSearchActions(app, results, query, onClose);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            // Keys that belong to an input method: Enter commits the text being
            // composed (Japanese, Chinese), the arrows pick a candidate. WebKit
            // ends the composition before the keydown, which leaves only 229.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            handleSemanticSearchKey(e.nativeEvent, {
                resultCount: results.length,
                moveSelection: (delta) =>
                    setSelectedIndex((prev) => clampSelection(prev + delta, results.length)),
                open: (pane) => openNote(selectedIndex, pane),
                insertLink: () => insertLink(selectedIndex),
                createNote: () => {
                    void createNote();
                },
                close: onDismiss,
            });
        },
        [results, selectedIndex, setSelectedIndex, openNote, insertLink, createNote, onDismiss]
    );

    return (
        <>
            <div className="prompt-input-container">
                <input
                    ref={inputRef}
                    type="text"
                    className="prompt-input"
                    placeholder="Search by semantic similarity..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleKeyDown}
                />
                {isSearching && <div className="semantic-search-spinner" />}
            </div>

            {tokenWarning && (
                <div className="semantic-search-warning">{tokenWarning}</div>
            )}

            <div className="prompt-results">
                <SearchEmptyState
                    query={query}
                    isSearching={isSearching}
                    searchedQuery={searchedQuery}
                    resultCount={results.length}
                />
                {rows.map(({ note, file, title }, index) => (
                    <SearchResultItem
                        key={note.path}
                        note={note}
                        file={file}
                        isSelected={index === selectedIndex}
                        noteDisplayMode={noteDisplayMode}
                        shownTitles={shownTitles}
                        title={title}
                        onSelect={() => setSelectedIndex(index)}
                        onOpen={(pane) => openNote(index, pane)}
                        onInsertLink={() => insertLink(index)}
                    />
                ))}
            </div>

            <SearchInstructions />
        </>
    );
};

export interface SemanticSearchModalOptions {
    /**
     * Runs after the modal closes without opening or creating a note
     * (Esc, click outside), so the caller can take focus back.
     */
    onDismissed?: () => void;
    /** Frontmatter property shown instead of the file name (title-property spec). */
    titleProperty?: string;
}

export class SemanticSearchModal extends Modal {
    private root: Root | null = null;
    private textSearchService: TextSearchService;
    private noteDisplayMode: "title" | "path" | "smart";
    private options: SemanticSearchModalOptions;
    private actedOn = false;

    constructor(
        app: App,
        textSearchService: TextSearchService,
        noteDisplayMode: "title" | "path" | "smart",
        options: SemanticSearchModalOptions = {}
    ) {
        super(app);
        this.textSearchService = textSearchService;
        this.noteDisplayMode = noteDisplayMode;
        this.options = options;
    }

    onOpen() {
        const { modalEl } = this;

        // Remove modal class and add prompt class to match Quick Switcher styling
        modalEl.removeClass("modal");
        modalEl.addClass("prompt");
        modalEl.addClass("semantic-search-modal");

        // Remove unnecessary modal elements to match Quick Switcher structure
        modalEl.querySelector(".modal-close-button")?.remove();
        modalEl.querySelector(".modal-header")?.remove();
        modalEl.querySelector(".modal-content")?.remove();

        // Render directly to modalEl (like Quick Switcher)
        this.root = createRoot(modalEl);
        this.root.render(
            <SemanticSearchContent
                app={this.app}
                textSearchService={this.textSearchService}
                noteDisplayMode={this.noteDisplayMode}
                titleProperty={this.options.titleProperty ?? ""}
                onClose={() => {
                    this.actedOn = true;
                    this.close();
                }}
                onDismiss={() => this.close()}
            />
        );
    }

    onClose() {
        if (this.root) {
            this.root.unmount();
            this.root = null;
        }
        const { contentEl } = this;
        contentEl.empty();
        const { onDismissed } = this.options;
        if (!this.actedOn && onDismissed) {
            // After Obsidian finishes its own close handling.
            window.setTimeout(onDismissed, 0);
        }
    }
}
