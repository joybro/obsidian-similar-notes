import { onNoteMovedOrDeleted } from "@/application/similarNoteResults";
import { titleFromPath } from "@/domain/model/NoteChunk";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchService } from "@/domain/service/TextSearchService";
import { searchFailureNoticeText } from "@/utils/errorHandling";
import type { App } from "obsidian";
import { Notice } from "obsidian";
import { useCallback, useEffect, useRef, useState } from "react";

export const MIN_SEARCH_LENGTH = 3;
const DEBOUNCE_MS = 300;

const movedTo = (note: SimilarNote, path: string) =>
    new SimilarNote(titleFromPath(path), path, note.similarity, note.similarChunk, note.sourceChunk, note.isLinked);

interface ResultList {
    results: SimilarNote[];
    selectedIndex: number;
}

function withoutRow({ results, selectedIndex: i }: ResultList, gone: number): ResultList {
    // The highlight stays on its note, or goes to the one that takes the place.
    const moveUp = i > gone || i === results.length - 1;
    return { results: results.filter((_, row) => row !== gone), selectedIndex: moveUp ? i - 1 : i };
}

/**
 * The results on screen and the highlighted row, kept in step with the vault.
 * Opening a row by a path no note has any more makes Obsidian create an empty
 * note there. A deleted or renamed folder sends one event per note before
 * anything is drawn again, so each change starts from the list the one before
 * it left, not from the list on screen.
 */
function useResultList(app: App) {
    const [list, setList] = useState<ResultList>({ results: [], selectedIndex: 0 });
    useEffect(
        () =>
            onNoteMovedOrDeleted(app.vault, (path, oldPath, deleted) =>
                setList((list) => {
                    const changed = list.results.findIndex((note) => note.path === oldPath);
                    if (changed < 0) return list;
                    if (deleted) return withoutRow(list, changed);
                    return { ...list, results: list.results.map((note, i) => (i === changed ? movedTo(note, path) : note)) };
                })
            ),
        [app]
    );
    // New results start with the highlight on the first row.
    const setResults = useCallback((results: SimilarNote[]) => setList({ results, selectedIndex: 0 }), []);
    const setSelectedIndex = useCallback(
        (next: number | ((index: number) => number)) =>
            setList((list) => ({
                ...list,
                selectedIndex: typeof next === "function" ? next(list.selectedIndex) : next,
            })),
        []
    );
    return { ...list, setResults, setSelectedIndex };
}

/** The search modal's query, its debounced search and the results on screen. */
export function useSemanticSearch(app: App, textSearchService: TextSearchService) {
    const [query, setQuery] = useState("");
    const { results, selectedIndex, setResults, setSelectedIndex } = useResultList(app);
    const [isSearching, setIsSearching] = useState(false);
    // The query whose search last finished without error. "No similar notes
    // found" is only true for that query; while a newer query waits for its debounced search,
    // nothing is known about it yet.
    const [searchedQuery, setSearchedQuery] = useState<string | null>(null);
    const [tokenWarning, setTokenWarning] = useState<string | null>(null);
    const debounceRef = useRef<number | null>(null);
    // A provider that is down fails every debounced search, so a notice per
    // failure would stack while the user types. Say it once per open modal
    // (this hook's state dies with the modal), and again only after a search
    // succeeds. No global cooldown: reopening after a settings change must be
    // able to say it again.
    const failureNoticeShownRef = useRef(false);
    // Each search started (or a query cut below the minimum) takes a new id.
    // Only the latest one may touch the state: a slower earlier search that
    // answers last must not replace the results of the query in the box.
    const latestSearchRef = useRef(0);

    const performSearch = useCallback(
        async (searchQuery: string) => {
            const searchId = ++latestSearchRef.current;
            if (searchQuery.length < MIN_SEARCH_LENGTH) {
                setResults([]);
                setTokenWarning(null);
                setIsSearching(false);
                return;
            }

            setIsSearching(true);
            try {
                const searchResult =
                    await textSearchService.findSimilarNotesFromText(searchQuery);
                if (searchId !== latestSearchRef.current) return;

                if (searchResult.isOverLimit) {
                    setTokenWarning(
                        `Text truncated: ${searchResult.tokenCount}→${searchResult.maxTokens} tokens`
                    );
                } else {
                    setTokenWarning(null);
                }
                // The index can be behind the vault: a note just renamed or
                // deleted is still found under its old path.
                setResults(searchResult.similarNotes.filter(
                    (note) => app.vault.getAbstractFileByPath(note.path) !== null
                ));
                setSearchedQuery(searchQuery);
                failureNoticeShownRef.current = false;
            } catch (error) {
                console.error("Search error:", error);
                if (searchId !== latestSearchRef.current) return;
                setResults([]);
                // A failed search found nothing out about this query, so it
                // must not read as "No similar notes found": leave
                // searchedQuery unset for it and say the search failed.
                setSearchedQuery(null);
                if (!failureNoticeShownRef.current) {
                    failureNoticeShownRef.current = true;
                    new Notice(searchFailureNoticeText(error));
                }
            } finally {
                if (searchId === latestSearchRef.current) {
                    setIsSearching(false);
                }
            }
        },
        [app, textSearchService, setResults]
    );

    useEffect(() => {
        if (debounceRef.current) window.clearTimeout(debounceRef.current);
        debounceRef.current = window.setTimeout(() => void performSearch(query), DEBOUNCE_MS);
        return () => {
            if (debounceRef.current) window.clearTimeout(debounceRef.current);
        };
    }, [query, performSearch]);

    return { query, setQuery, results, selectedIndex, setSelectedIndex, isSearching, searchedQuery, tokenWarning };
}
