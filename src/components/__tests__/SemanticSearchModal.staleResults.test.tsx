import { fireEvent } from "@testing-library/react";
import { act } from "react";
import { TFile, type App } from "obsidian";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchResult, TextSearchService } from "@/domain/service/TextSearchService";
import { SemanticSearchModal } from "../SemanticSearchModal";

const withObsidianHelpers = (el: HTMLElement) =>
    Object.assign(el, {
        empty: () => el.replaceChildren(),
        addClass: (c: string) => el.classList.add(c),
        removeClass: (c: string) => el.classList.remove(c),
    });

// jsdom has no layout; the selected row scrolls itself into view.
Element.prototype.scrollIntoView = () => {};

const resultFor = (title: string): TextSearchResult => ({
    similarNotes: [new SimilarNote(title, `${title}.md`, 0.8, "preview", title)],
    tokenCount: 1,
    maxTokens: 512,
    isOverLimit: false,
});

/** A search service whose answers the test releases one by one, in any order. */
function controlledService() {
    const pending = new Map<string, (r: TextSearchResult) => void>();
    const findSimilarNotesFromText = vi.fn(
        (query: string) =>
            new Promise<TextSearchResult>((resolve) => {
                pending.set(query, resolve);
            })
    );
    return {
        service: { findSimilarNotesFromText } as unknown as TextSearchService,
        answer: (query: string, r: TextSearchResult) => pending.get(query)!(r),
    };
}

function openModal(service: TextSearchService) {
    const modal = new SemanticSearchModal(
        { vault: { getAbstractFileByPath: (p: string) => new TFile(p), on: () => ({}), offref: () => {} }, metadataCache: { getFileCache: () => null } } as unknown as App,
        service,
        "title"
    );
    withObsidianHelpers(modal.modalEl);
    withObsidianHelpers(modal.contentEl);
    document.body.appendChild(modal.modalEl);
    act(() => modal.onOpen());
    return modal;
}

const titles = (modal: SemanticSearchModal) =>
    Array.from(modal.modalEl.querySelectorAll(".suggestion-title")).map((el) => el.textContent);

describe("SemanticSearchModal results belong to the query in the box", () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    test("an older query's search that answers last does not replace the newer query's results", async () => {
        vi.useFakeTimers();
        const { service, answer } = controlledService();
        const modal = openModal(service);
        const input = modal.modalEl.querySelector("input")!;

        // "coffee" is searched; while its (slow, remote) search runs the user
        // types on and "coffee shop" is searched too.
        act(() => {
            fireEvent.change(input, { target: { value: "coffee" } });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        act(() => {
            fireEvent.change(input, { target: { value: "coffee shop" } });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });

        // The newer search answers first, then the older one.
        await act(async () => {
            answer("coffee shop", resultFor("Cafe list"));
        });
        await act(async () => {
            answer("coffee", resultFor("Coffee beans"));
        });

        expect(input.value).toBe("coffee shop");
        expect(titles(modal)).toEqual(["Cafe list"]);
    });

    test("a search still running when the query is erased below the minimum leaves no results", async () => {
        vi.useFakeTimers();
        const { service, answer } = controlledService();
        const modal = openModal(service);
        const input = modal.modalEl.querySelector("input")!;

        act(() => {
            fireEvent.change(input, { target: { value: "coffee" } });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        act(() => {
            fireEvent.change(input, { target: { value: "" } });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
        });
        await act(async () => {
            answer("coffee", resultFor("Coffee beans"));
        });

        expect(input.value).toBe("");
        expect(titles(modal)).toEqual([]);
    });
});
