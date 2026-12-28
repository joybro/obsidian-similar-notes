import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import type { MarkdownView, TFile, Workspace } from "obsidian";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, test, vi } from "vitest";

// Helper function to create mock TFile objects
const createMockTFile = (path: string): TFile => ({
    path,
    name: path.split('/').pop() || '',
    extension: path.split('.').pop() || '',
    basename: path.split('/').pop()?.split('.')[0] || '',
    stat: { 
        mtime: Date.now(), 
        ctime: Date.now(), 
        size: 100 
    },
    vault: {} as any,
    parent: {} as any
});
import NoteBottomViewReact from "../NoteBottomViewReact";

// Vitest will automatically use the mock from src/__mocks__/obsidian.ts
vi.mock("obsidian");

// Define the SimilarNote type to match what your component expects
interface SimilarNote {
    file: TFile;
    title: string;
    preview: string;
    similarity: number;
    isLinked?: boolean;
}

describe("SimilarNotesViewReact", () => {
    let mockWorkspace: Partial<Workspace>;
    let mockLeaf: MarkdownView;
    let mockOpenLinkText: (
        linktext: string,
        sourcePath: string,
        newLeaf?: boolean
    ) => Promise<void>;
    let bottomViewModelSubject$: BehaviorSubject<{
        currentFile: TFile;
        similarNoteEntries: SimilarNote[];
        noteDisplayMode: "title" | "path" | "smart";
        showLinkButton: boolean;
    }>;
    let currentFile: TFile;

    beforeEach(() => {
        // Obsidian's openLinkText returns a Promise; the view chains .catch on it.
        mockOpenLinkText = vi.fn().mockResolvedValue(undefined);
        mockLeaf = {
            file: undefined,
        } as unknown as MarkdownView;
        mockWorkspace = {
            getLeaf: vi.fn().mockReturnValue(mockLeaf),
            openLinkText: mockOpenLinkText,
            trigger: vi.fn(),
            // The note is open in a markdown view.
            getActiveViewOfType: vi.fn(() => mockLeaf) as never,
            getMostRecentLeaf: vi.fn(() => null),
        };
        currentFile = createMockTFile("current-file.md");
        bottomViewModelSubject$ = new BehaviorSubject({
            currentFile,
            similarNoteEntries: [
                {
                    file: createMockTFile("similar1.md"),
                    title: "Similar Note 1",
                    preview: "Preview of Similar Note 1",
                    similarity: 0.95,
                },
                {
                    file: createMockTFile("similar2.md"),
                    title: "Similar Note 2",
                    preview: "Preview of Similar Note 2",
                    similarity: 0.85,
                },
            ],
            noteDisplayMode: "title",
            showLinkButton: false,
        });
        mockLeaf.file = currentFile;
    });

    test("renders header with correct text", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );

        expect(screen.getByText("Similar notes")).toBeInTheDocument();
        expect(await screen.findByText("Similar Note 1")).toBeInTheDocument();
    });

    test.each([["sidebar", 2], ["bottom", 1]] as const)("the %s shows as many rows as its own setting", async (viewType, count) => {
        bottomViewModelSubject$.next({
            ...bottomViewModelSubject$.value, sidebarResultCount: 2, bottomResultCount: 1,
        });
        const { container } = render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType={viewType}
            />
        );
        expect(await screen.findByText("Similar Note 1")).toBeInTheDocument();
        expect(container.querySelectorAll(".search-result")).toHaveLength(count);
    });

    test("renders similar notes when provided", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );

        expect(await screen.findByText("Similar Note 1")).toBeInTheDocument();
        expect(await screen.findByText("Similar Note 2")).toBeInTheDocument();
        expect(await screen.findByText("0.95")).toBeInTheDocument();
        expect(await screen.findByText("0.85")).toBeInTheDocument();
    });

    test("Smart shows the paths of rows with the same title", async () => {
        const entry = (path: string, title: string): SimilarNote => ({
            file: createMockTFile(path),
            title,
            preview: "",
            similarity: 0.9,
        });
        bottomViewModelSubject$.next({
            currentFile,
            similarNoteEntries: [
                entry("z/1.md", "Weekly review"),
                entry("z/2.md", "Weekly review"),
                entry("a/index.md", "Garden"),
                entry("b/index.md", "Kitchen"),
            ],
            noteDisplayMode: "smart",
            showLinkButton: false,
        });
        const { container } = render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );

        await screen.findByText("Garden");
        expect(
            Array.from(container.querySelectorAll(".search-result .tree-item-inner")).map((el) => el.textContent)
        ).toEqual(["z/1", "z/2", "Garden", "Kitchen"]);
    });

    test("hides content when collapsed", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );

        await screen.findByText("Similar Note 1");
        fireEvent.click(screen.getByText("Similar notes"));
        expect(screen.queryByText("Similar Note 1")).not.toBeInTheDocument();
    });

    test("shows empty state when no similar notes", async () => {
        bottomViewModelSubject$.next({
            currentFile,
            similarNoteEntries: [],
            noteDisplayMode: "title",
        });
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );
        // 클래스 이름으로 빈 상태 요소를 찾음
        await waitFor(() => {
            const emptyStateEl = screen.getByText("No similar notes found.");
            expect(emptyStateEl).toBeInTheDocument();
        });
    });

    test.each([
        [{ kind: "unwritten" }, "Write a few lines and similar notes will appear here."],
        [
            { kind: "excluded-cloud", provider: "OpenAI" },
            "This note is excluded from the index, so it isn't sent to OpenAI.",
        ],
        [
            { kind: "embedding-failed" },
            "Couldn't analyze this note. Check the model in Settings, then reopen the note.",
        ],
        [
            { kind: "search-failed" },
            "Couldn't search for similar notes. Reopen the note to try again, or restart Obsidian if it keeps happening.",
        ],
        [
            { kind: "model-download-failed" },
            "Couldn't download the model. Check your connection, then reopen the note.",
        ],
        [
            { kind: "model-load-failed" },
            "Couldn't load the model. Check the model in Settings.",
        ],
        [{ kind: "model-unreachable", check: "internet" }, "Couldn't reach the model server. Check your internet connection, then reopen the note."],
        [{ kind: "model-unreachable", check: "server" }, "Couldn't reach the model server. Check the server URL and that the server is running, then reopen the note."],
        [{ kind: "model-unreachable", check: "ollama" }, "Couldn't reach the model server. If you use Ollama, check that it's running, then reopen the note."],
        [{ kind: "model-server-failed", cause: "error" }, "The model server had an error. Wait a moment, then reopen the note."],
        [{ kind: "model-server-failed", cause: "timeout" }, "The model server didn't answer in time. Wait a moment, then reopen the note."],
        [{ kind: "limit-reached", limit: "usage", server: "OpenAI", scope: "load" }, "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "rate", server: "OpenAI", scope: "load" }, "OpenAI's rate limit was reached. Wait a moment, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "usage", server: "OpenAI", scope: "note" }, "OpenAI's usage limit was reached. Check the limits in your OpenAI account, then reopen the note."],
        [{ kind: "limit-reached", limit: "rate", server: "OpenAI", scope: "note" }, "OpenAI's rate limit was reached. Wait a moment, then reopen the note."],
        [{ kind: "limit-reached", limit: "usage", server: "Gemini", scope: "load" }, "Gemini's usage limit was reached. Check the limits in Google AI Studio, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "rate", server: "Gemini", scope: "load" }, "Gemini's rate limit was reached. Wait a moment, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "usage", server: "Gemini", scope: "note" }, "Gemini's usage limit was reached. Check the limits in Google AI Studio, then reopen the note."],
        [{ kind: "limit-reached", limit: "rate", server: "Gemini", scope: "note" }, "Gemini's rate limit was reached. Wait a moment, then reopen the note."],
        [{ kind: "limit-reached", limit: "usage", server: null, scope: "load" }, "The model server's usage limit was reached. Check your limits with the provider, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "rate", server: null, scope: "load" }, "The model server's rate limit was reached. Wait a moment, then click the Similar Notes icon in the status bar and choose Retry."],
        [{ kind: "limit-reached", limit: "usage", server: null, scope: "note" }, "The model server's usage limit was reached. Check your limits with the provider, then reopen the note."],
        [{ kind: "limit-reached", limit: "rate", server: null, scope: "note" }, "The model server's rate limit was reached. Wait a moment, then reopen the note."],
        [
            { kind: "needs-api-key", provider: "OpenAI" },
            "Add your OpenAI API key in Settings to see similar notes.",
        ],
        [
            { kind: "needs-api-key", provider: "Gemini" },
            "Add your Gemini API key in Settings to see similar notes.",
        ],
        [
            { kind: "below-threshold", threshold: 0.5 },
            "No notes above the minimum similarity (0.50).",
        ],
        [
            { kind: "indexing", remaining: 1240 },
            "Indexing your vault: 1,240 notes left. Results fill in as notes are indexed.",
        ],
        [
            { kind: "indexing", remaining: 1 },
            "Indexing your vault: 1 note left. Results fill in as notes are indexed.",
        ],
        [{ kind: "none" }, "No similar notes found."],
    ] as const)("empty panel says why: %o", async (emptyReason, text) => {
        bottomViewModelSubject$.next({
            currentFile,
            similarNoteEntries: [],
            emptyReason,
            noteDisplayMode: "title",
            sidebarResultCount: 10,
            bottomResultCount: 5,
        });
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="bottom"
            />
        );
        const el = await screen.findByText(text);
        expect(el).toBeInTheDocument();
        // Only the confirmed failures are styled as an error
        expect(el.classList.contains("is-error")).toBe(
            [
                "embedding-failed",
                "search-failed",
                "model-download-failed",
                "model-load-failed",
                "model-unreachable",
                "model-server-failed",
                "limit-reached",
            ].includes(emptyReason.kind)
        );
    });

    test.each([
        {
            viewType: "bottom",
            emptyReason: { kind: "needs-api-key", provider: "OpenAI" },
            line: "Add your OpenAI API key in Settings to see similar notes.",
        },
        {
            viewType: "sidebar",
            emptyReason: { kind: "needs-api-key", provider: "OpenAI" },
            line: "Add your OpenAI API key in Settings to see similar notes.",
        },
        {
            viewType: "bottom",
            emptyReason: { kind: "model-load-failed" },
            line: "Couldn't load the model. Check the model in Settings.",
        },
        {
            viewType: "sidebar",
            emptyReason: { kind: "model-load-failed" },
            line: "Couldn't load the model. Check the model in Settings.",
        },
        // An unreachable server whose address is in Settings (Ollama, an
        // OpenAI-compatible server): the address may be what is wrong.
        {
            viewType: "bottom",
            emptyReason: { kind: "model-unreachable", check: "ollama" },
            line: "Couldn't reach the model server. If you use Ollama, check that it's running, then reopen the note.",
        },
        {
            viewType: "sidebar",
            emptyReason: { kind: "model-unreachable", check: "server" },
            line: "Couldn't reach the model server. Check the server URL and that the server is running, then reopen the note.",
        },
        {
            viewType: "bottom",
            emptyReason: { kind: "embedding-failed" },
            line: "Couldn't analyze this note. Check the model in Settings, then reopen the note.",
        },
        {
            viewType: "sidebar",
            emptyReason: { kind: "embedding-failed" },
            line: "Couldn't analyze this note. Check the model in Settings, then reopen the note.",
        },
    ] as const)(
        "a line that sends the user to Settings offers one Open settings button that opens the plugin's tab: %o",
        async ({ viewType, emptyReason, line }) => {
            const open = vi.fn();
            const openTabById = vi.fn();
            Object.assign(mockLeaf, { app: { setting: { open, openTabById } } });
            bottomViewModelSubject$.next({
                currentFile,
                similarNoteEntries: [],
                emptyReason: emptyReason,
                noteDisplayMode: "title",
                sidebarResultCount: 10,
                bottomResultCount: 5,
            } as never);
            render(
                <NoteBottomViewReact
                    workspace={mockWorkspace as unknown as Workspace}
                    leaf={mockLeaf}
                    bottomViewModelSubject$={bottomViewModelSubject$}
                    vaultName="test-vault"
                    viewType={viewType}
                />
            );
            await screen.findByText(line);
            const buttons = screen.getAllByRole("button", { name: "Open settings" });
            expect(buttons).toHaveLength(1);
            // A plain button, one step below the call-to-action weight.
            expect(buttons[0].classList.contains("mod-cta")).toBe(false);
            fireEvent.click(buttons[0]);
            expect(open).toHaveBeenCalledTimes(1);
            expect(openTabById).toHaveBeenCalledWith("similar-notes");
        }
    );

    test("the Open settings button leaves with the missing-key line once the key is applied", async () => {
        bottomViewModelSubject$.next({
            currentFile,
            similarNoteEntries: [],
            emptyReason: { kind: "needs-api-key", provider: "Gemini" },
            noteDisplayMode: "title",
            sidebarResultCount: 10,
            bottomResultCount: 5,
        } as never);
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="bottom"
            />
        );
        expect(await screen.findByRole("button", { name: "Open settings" })).toBeInTheDocument();
        act(() => {
            bottomViewModelSubject$.next({
                currentFile,
                similarNoteEntries: [],
                emptyReason: { kind: "loading" },
                noteDisplayMode: "title",
                sidebarResultCount: 10,
                bottomResultCount: 5,
            } as never);
        });
        expect(await screen.findByText("Looking for similar notes…")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Open settings" })).not.toBeInTheDocument();
    });

    test.each([
        { kind: "model-download-failed" },
        // OpenAI's or Gemini's own server with the internet down: Settings
        // holds nothing to fix, so the line must not point there.
        { kind: "model-unreachable", check: "internet" },
        { kind: "model-server-failed", cause: "error" },
        { kind: "search-failed" },
        { kind: "none" },
        { kind: "unwritten" },
    ] as const)("no other empty line gets the Open settings button: %o", async (emptyReason) => {
        bottomViewModelSubject$.next({
            currentFile,
            similarNoteEntries: [],
            emptyReason,
            noteDisplayMode: "title",
            sidebarResultCount: 10,
            bottomResultCount: 5,
        } as never);
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="bottom"
            />
        );
        await screen.findByText(/./, { selector: ".search-empty-state" });
        expect(screen.queryByRole("button", { name: "Open settings" })).not.toBeInTheDocument();
    });

    test("before the first result for its note arrives the panel says it is looking", async () => {
        // The latest model is for another note (or the coordinator's initial
        // value at startup), so this view has nothing to show yet.
        mockLeaf.file = createMockTFile("just-opened.md");
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="sidebar"
            />
        );

        expect(screen.getByText("Looking for similar notes…")).toBeInTheDocument();
        expect(screen.queryByText("No similar notes found.")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Expand all")).not.toBeInTheDocument();

        // The search for this note comes back empty: now "none found" is true.
        (bottomViewModelSubject$ as BehaviorSubject<unknown>).next({
            currentFile: mockLeaf.file,
            similarNoteEntries: [],
            emptyReason: { kind: "none" },
            noteDisplayMode: "title",
            sidebarResultCount: 10,
            bottomResultCount: 5,
        });
        expect(await screen.findByText("No similar notes found.")).toBeInTheDocument();
        expect(screen.queryByText("Looking for similar notes…")).not.toBeInTheDocument();
    });

    test("분할 창의 검색하지 않은 아래 패널은 상태를 꾸며 내지 않는다", () => {
        const passiveFile = createMockTFile("passive.md");
        const passiveLeaf = { file: passiveFile } as MarkdownView;
        const view = render(
            <NoteBottomViewReact
                workspace={mockWorkspace as Workspace}
                leaf={passiveLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="bottom"
            />
        );

        expect(screen.getByText("Similar notes")).toBeInTheDocument();
        expect(view.container.querySelector(".search-empty-state")).toBeNull();
        expect(screen.queryByText("Similar Note 1")).not.toBeInTheDocument();

        act(() => {
            (bottomViewModelSubject$ as BehaviorSubject<unknown>).next({
                currentFile: passiveFile,
                similarNoteEntries: [],
                emptyReason: { kind: "loading" },
                noteDisplayMode: "title",
                sidebarResultCount: 10,
                bottomResultCount: 5,
            });
        });
        expect(screen.getByText("Looking for similar notes…")).toBeInTheDocument();

        act(() => {
            (bottomViewModelSubject$ as BehaviorSubject<unknown>).next({
                currentFile: passiveFile,
                similarNoteEntries: [],
                emptyReason: { kind: "none" },
                noteDisplayMode: "title",
                sidebarResultCount: 10,
                bottomResultCount: 5,
            });
        });
        expect(screen.getByText("No similar notes found.")).toBeInTheDocument();
    });

    test("sidebar with no note to follow drops the results and says to open a note", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType="sidebar"
            />
        );
        await screen.findByText("Similar Note 1");

        // The last note is closed (or a canvas/PDF tab becomes the most
        // recent one): the followed view has no file and the coordinator
        // emits an empty model.
        (mockLeaf as { file: TFile | null }).file = null;
        (bottomViewModelSubject$ as BehaviorSubject<unknown>).next({
            currentFile: null,
            similarNoteEntries: [],
            emptyReason: { kind: "no-note" },
            noteDisplayMode: "title",
            sidebarResultCount: 10,
            bottomResultCount: 5,
        });

        expect(
            await screen.findByText("Open a note and similar notes will appear here.")
        ).toBeInTheDocument();
        expect(screen.queryByText("Similar Note 1")).not.toBeInTheDocument();
        expect(screen.queryByText("No similar notes found.")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Expand all")).not.toBeInTheDocument();
    });

    test("calls openFile when note is clicked", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );
        const noteElement = await screen.findByText("Similar Note 1");
        fireEvent.click(noteElement);
        expect(mockOpenLinkText).toHaveBeenCalledWith("similar1.md", "", false);
    });

    test("emits hover-link for Page Preview when a note row is hovered (issue #55)", async () => {
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );
        const noteElement = await screen.findByText("Similar Note 1");
        fireEvent.mouseOver(noteElement);
        expect(mockWorkspace.trigger).toHaveBeenCalledWith(
            "hover-link",
            expect.objectContaining({
                source: "similar-notes",
                linktext: "similar1.md",
                hoverParent: expect.objectContaining({ hoverPopover: null }),
                targetEl: expect.any(HTMLElement),
            })
        );
    });

    const renderDefault = () =>
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as unknown as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
            />
        );

    test("Cmd/Ctrl-click opens the note in a new tab", async () => {
        renderDefault();
        fireEvent.click(await screen.findByText("Similar Note 1"), { metaKey: true });
        expect(mockOpenLinkText).toHaveBeenCalledWith("similar1.md", "", true);
        fireEvent.click(screen.getByText("Similar Note 2"), { ctrlKey: true });
        expect(mockOpenLinkText).toHaveBeenCalledWith("similar2.md", "", true);
    });

    test("dragging a row carries a wiki link to the full note path", async () => {
        renderDefault();
        const data: Record<string, string> = {};
        const dataTransfer = {
            setData: (type: string, value: string) => { data[type] = value; },
            effectAllowed: "none",
        };
        const row = (await screen.findByText("Similar Note 1")).closest(".tree-item-self");
        fireEvent.dragStart(row as Element, { dataTransfer });
        expect(data["text/plain"]).toBe("[[similar1.md]]");
        expect(data["text/html"]).toBe('<a href="similar1.md">[[similar1.md]]</a>');
        expect(dataTransfer.effectAllowed).toBe("all");
    });

    test.each(["sidebar", "bottom"] as const)("%s 결과 메뉴는 지원하는 열기 위치를 순서대로 제공한다", async (viewType) => {
        const { Menu, Platform } = await import("obsidian");
        const hostFields = ["isPhone", "isDesktopApp", "isDesktop", "canSplit", "canPopoutWindow"] as const;
        const hostDescriptors = hostFields.map((field) => Object.getOwnPropertyDescriptor(Platform, field));
        const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
        const items: { title: string; click?: () => void }[] = [];
        const addItem = vi.mocked(Menu.prototype.addItem).mockImplementation(function (this: unknown, cb) {
            const entry: { title: string; click?: () => void } = { title: "" };
            const item = {
                setTitle: (t: string) => { entry.title = t; return item; },
                onClick: (fn: () => void) => { entry.click = fn; return item; },
            };
            (cb as (i: typeof item) => void)(item);
            items.push(entry);
            return this as never;
        });
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        try {
            render(
                <NoteBottomViewReact
                    workspace={mockWorkspace as Workspace}
                    leaf={mockLeaf}
                    bottomViewModelSubject$={bottomViewModelSubject$}
                    vaultName="test-vault"
                    viewType={viewType}
                />
            );
            const result = await screen.findByText("Similar Note 2");
            const right = "Open to the right";
            const newWindow = "Open in new window";
            // Columns follow hostFields; undefined is an Obsidian version without the property.
            for (const [host, supported] of [
                [[false, true, true, true, true], [right, newWindow]],
                [[false, true, true, true, false], [right]],
                [[false, true, true, false, false], []],
                [[true, false, false, false, true], [newWindow]],
                [[true, false, false, true, false], [right]],
                [[true, false, false, undefined, undefined], []],
                [[false, false, false, undefined, undefined], [right]],
                [[false, true, true, undefined, undefined], [right, newWindow]],
                [[false, true, false, undefined, undefined], [right]],
                [[false, false, true, undefined, undefined], [right]],
            ] as [(boolean | undefined)[], string[]][]) {
                hostFields.forEach((field, i) => Object.defineProperty(Platform, field, { value: host[i], configurable: true }));
                items.length = 0;
                fireEvent.contextMenu(result);
                expect(items.map((item) => item.title)).toEqual(["Open link", "Open in new tab", ...supported, "Copy Obsidian URL"]);
                expect(vi.mocked(Menu.prototype.showAtMouseEvent)).toHaveBeenCalled();
                items.find((item) => item.title === "Open link")?.click?.();
                expect(mockOpenLinkText).toHaveBeenLastCalledWith("similar2.md", "", false);
                items.find((item) => item.title === "Open in new tab")?.click?.();
                expect(mockOpenLinkText).toHaveBeenLastCalledWith("similar2.md", "", true);
                if (supported.includes(right)) {
                    items.find((item) => item.title === right)?.click?.();
                    expect(mockOpenLinkText).toHaveBeenLastCalledWith("similar2.md", "", "split");
                }
                if (supported.includes(newWindow)) {
                    items.find((item) => item.title === newWindow)?.click?.();
                    expect(mockOpenLinkText).toHaveBeenLastCalledWith("similar2.md", "", "window");
                }
                items.find((item) => item.title === "Copy Obsidian URL")?.click?.();
                expect(writeText).toHaveBeenCalledWith("obsidian://open?vault=test-vault&file=similar2.md");
            }
        } finally {
            hostFields.forEach((field, i) => {
                const descriptor = hostDescriptors[i];
                if (descriptor) Object.defineProperty(Platform, field, descriptor);
                else Reflect.deleteProperty(Platform, field);
            });
            if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
            else Reflect.deleteProperty(navigator, "clipboard");
            addItem.mockRestore();
        }
    });

    const renderLinkAction = (viewType: "sidebar" | "bottom") => {
        bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, showLinkButton: true });
        return render(
            <NoteBottomViewReact
                workspace={mockWorkspace as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType={viewType}
            />
        );
    };

    test("a Link press right after the list changed to another note writes nothing", async () => {
        const generateMarkdownLink = vi.fn(() => "[[x]]");
        const write = vi.fn(async () => undefined);
        Object.assign(mockLeaf, { app: { fileManager: { generateMarkdownLink }, vault: { process: write } } });
        // In reading view: the link is written to the file.
        Object.assign(mockLeaf, { getMode: () => "preview" });
        const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
        renderLinkAction("sidebar");
        const other = createMockTFile("other-window.md");
        (mockLeaf as { file: TFile }).file = other;
        act(() => bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, currentFile: other }));
        const link = () => screen.getByRole("button", { name: "Add link to Similar Note 1 at the end of this note" });

        now.mockReturnValue(10_900);
        await act(async () => fireEvent.click(link()));
        expect(write).not.toHaveBeenCalled();

        now.mockReturnValue(11_100);
        await act(async () => fireEvent.click(link()));
        expect(write).toHaveBeenCalledWith(other, expect.any(Function));
        now.mockRestore();
    });
    const linkButton = () => screen.findByRole("button", { name: "Add link to Similar Note 1 at the end of this note" });

    test.each(["sidebar", "bottom"] as const)("shows link buttons only when enabled in the %s", async (viewType) => {
        bottomViewModelSubject$.next({
            ...bottomViewModelSubject$.value,
            similarNoteEntries: [
                bottomViewModelSubject$.value.similarNoteEntries[0],
                { ...bottomViewModelSubject$.value.similarNoteEntries[1], isLinked: true },
            ],
        });
        render(
            <NoteBottomViewReact
                workspace={mockWorkspace as Workspace}
                leaf={mockLeaf}
                bottomViewModelSubject$={bottomViewModelSubject$}
                vaultName="test-vault"
                viewType={viewType}
            />
        );
        expect(screen.queryByRole("button", { name: /Add link to/ })).not.toBeInTheDocument();
        act(() => bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, showLinkButton: true }));
        expect(await linkButton()).toHaveAttribute("title", "Add link at the end of this note");
        expect(screen.getAllByRole("button", { name: /Add link to/ })).toHaveLength(1);
        expect(document.querySelector(".similar-notes-pane")).toHaveClass("has-link-button");
        act(() => bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, showLinkButton: false }));
        expect(screen.queryByRole("button", { name: /Add link to/ })).not.toBeInTheDocument();
        expect(document.querySelector(".similar-notes-pane")).not.toHaveClass("has-link-button");
    });

    test("no link button in the sidebar for a note shown by another plugin", () => {
        mockWorkspace.getActiveViewOfType = vi.fn(() => null);
        bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, showLinkButton: true });
        renderLinkAction("sidebar");
        expect(screen.getByText("Similar Note 1")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Add link to/ })).not.toBeInTheDocument();
        expect(document.querySelector(".similar-notes-pane")).not.toHaveClass("has-link-button");
    });

    test("the lower panel of a note keeps its link buttons while a canvas or a board beside it is in front", async () => {
        mockWorkspace.getActiveViewOfType = vi.fn(() => null);
        renderLinkAction("bottom");
        expect(await linkButton()).toBeInTheDocument();
    });

    test.each(["sidebar", "bottom"] as const)("links from the %s editor without opening the result", async (viewType) => {
        const editor = {
            lastLine: () => 1,
            getLine: () => "Unsaved text",
            getValue: () => "> A quote\n\nUnsaved text",
            replaceRange: vi.fn(),
        };
        const generateMarkdownLink = vi.fn(() => "[Target](folder/Target.md)");
        const activeView = { file: currentFile, getMode: () => "source", editor };
        Object.assign(mockLeaf, { app: { fileManager: { generateMarkdownLink } }, ...activeView });
        mockWorkspace.getActiveViewOfType = vi.fn().mockReturnValue(activeView);
        renderLinkAction(viewType);

        fireEvent.click(await linkButton());
        expect(generateMarkdownLink).toHaveBeenCalledWith(bottomViewModelSubject$.value.similarNoteEntries[0].file, currentFile.path);
        expect(editor.replaceRange).toHaveBeenCalledWith("\n[Target](folder/Target.md)\n", { line: 1, ch: 12 });
        expect(mockOpenLinkText).not.toHaveBeenCalled();
        expect(await screen.findByLabelText("Already linked")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Add link to Similar Note 1 at the end of this note" })).not.toBeInTheDocument();
    });

    test.each([
        ["undone before the note was saved: the button is back", {}, false],
        ["kept: the row stays linked", { "similar1.md": 1 }, true],
    ])("a link %s", async (_case, links, linked) => {
        const target = bottomViewModelSubject$.value.similarNoteEntries[0].file;
        const known = "similar1.md" in links ? { [target.path]: 1 } : {};
        const editor = { lastLine: () => 0, getLine: () => "Text", getValue: () => "Text", replaceRange: vi.fn() };
        const app = {
            fileManager: { generateMarkdownLink: () => "[[similar1]]" },
            metadataCache: { resolvedLinks: { [currentFile.path]: known } },
        };
        Object.assign(mockLeaf, { app, file: currentFile, getMode: () => "source", editor });
        renderLinkAction("bottom");
        const button = await linkButton();
        vi.useFakeTimers();
        try {
            await act(async () => fireEvent.click(button));
            await act(async () => vi.advanceTimersByTime(4900));
            expect(screen.getByLabelText("Already linked")).toBeInTheDocument();
            await act(async () => vi.advanceTimersByTime(200));
            expect(screen.queryAllByLabelText("Already linked")).toHaveLength(linked ? 1 : 0);
        } finally {
            vi.useRealTimers();
        }
    });

    test("the check of a link leaves the list of another note alone, and ends with the view", async () => {
        const app = {
            fileManager: { generateMarkdownLink: () => "[[similar1]]" },
            metadataCache: { resolvedLinks: {} },
            vault: { process: vi.fn(async () => undefined) },
        };
        Object.assign(mockLeaf, { app, file: currentFile, getMode: () => "preview" });
        const { unmount } = renderLinkAction("bottom");
        const button = await linkButton();
        vi.useFakeTimers();
        try {
            await act(async () => fireEvent.click(button));
            const other = createMockTFile("other.md");
            (mockLeaf as { file: TFile }).file = other;
            const { similarNoteEntries } = bottomViewModelSubject$.value;
            act(() => bottomViewModelSubject$.next({
                ...bottomViewModelSubject$.value,
                currentFile: other,
                similarNoteEntries: similarNoteEntries.map((entry) => ({ ...entry, isLinked: true })),
            }));
            await act(async () => vi.advanceTimersByTime(6000));
            expect(screen.getAllByLabelText("Already linked")).toHaveLength(similarNoteEntries.length);

            (mockLeaf as { file: TFile }).file = currentFile;
            act(() => bottomViewModelSubject$.next({ ...bottomViewModelSubject$.value, currentFile, similarNoteEntries }));
            await act(async () => vi.advanceTimersByTime(1100));
            const before = vi.getTimerCount();
            await act(async () => fireEvent.click(screen.getAllByRole("button", { name: /Add link to/ })[0]));
            expect(vi.getTimerCount()).toBe(before + 1);
            unmount();
            expect(vi.getTimerCount()).toBe(before);
        } finally {
            vi.useRealTimers();
        }
    });

    test("appends atomically in reading mode and prevents duplicate clicks while saving", async () => {
        let finish: (() => void) | undefined;
        const process = vi.fn((_file, update: (content: string) => string) => {
            expect(update("Existing\n")).toBe("Existing\n[[similar1]]\n");
            expect(update("Existing")).toBe("Existing\n[[similar1]]\n");
            expect(update("")).toBe("[[similar1]]\n");
            return new Promise<void>((resolve) => { finish = resolve; });
        });
        Object.assign(mockLeaf, {
            app: {
                fileManager: { generateMarkdownLink: () => "[[similar1]]" },
                vault: { process },
            },
            getMode: () => "preview",
        });
        renderLinkAction("bottom");
        const button = await linkButton();
        fireEvent.click(button);
        fireEvent.click(button);
        expect(process).toHaveBeenCalledTimes(1);
        expect(process).toHaveBeenCalledWith(currentFile, expect.any(Function));
        await act(async () => { finish?.(); });
        expect(await screen.findByLabelText("Already linked")).toBeInTheDocument();
    });

    test("does not add a link to a different note when the displayed results are stale", async () => {
        const generateMarkdownLink = vi.fn();
        Object.assign(mockLeaf, { app: { fileManager: { generateMarkdownLink } } });
        renderLinkAction("bottom");
        const button = await linkButton();
        mockLeaf.file = createMockTFile("other.md");
        fireEvent.click(button);
        expect(generateMarkdownLink).not.toHaveBeenCalled();
    });
});
