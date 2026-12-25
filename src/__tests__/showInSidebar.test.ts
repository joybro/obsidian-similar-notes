import { describe, expect, test, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class Base {
        app: unknown;
        manifest: unknown;
        constructor(app?: unknown, manifest?: unknown) {
            this.app = app;
            this.manifest = manifest;
        }
    }
    return {
        ...actual,
        Plugin: Base,
        ItemView: Base,
        EditorSuggest: Base,
        SuggestModal: Base,
        FuzzySuggestModal: Base,
        Component: Base,
        MarkdownRenderer: { render: vi.fn() },
    };
});
vi.mock("@/domain/service/transformers.worker", () => ({ default: class {} }));
vi.mock("@/adapter/orama/orama.worker", () => ({ default: class {} }));

import MainPlugin from "../main";

interface FakeLeaf { type: string }

// A right sidebar that behaves as Obsidian's (read in the Android app, 1.16.2):
// setViewState puts the view in the leaf but leaves a collapsed sidebar
// collapsed; only revealLeaf opens it and selects the tab.
function fakeWorkspace(hasRightLeaf = true) {
    const state = { collapsed: true, leaves: [] as FakeLeaf[], shown: null as FakeLeaf | null };
    const workspace = {
        getLeavesOfType: (type: string) => state.leaves.filter((leaf) => leaf.type === type),
        getRightLeaf: () => {
            if (!hasRightLeaf) return null;
            const leaf = {
                type: "empty",
                setViewState: (view: { type: string }) => {
                    leaf.type = view.type;
                    state.leaves.push(leaf);
                    return Promise.resolve();
                },
            };
            return leaf;
        },
        revealLeaf: (leaf: FakeLeaf) => {
            state.collapsed = false;
            state.shown = leaf;
            return Promise.resolve();
        },
    };
    return { state, workspace };
}

function pluginWith(workspace: unknown): MainPlugin {
    const plugin = new MainPlugin({ workspace } as never, { id: "similar-notes", version: "0.0.0" } as never);
    (plugin as unknown as { sidebarViewRegistered: boolean }).sidebarViewRegistered = true;
    return plugin;
}

describe("Show in sidebar", () => {
    test("the first press opens a collapsed sidebar on the new view", async () => {
        const { state, workspace } = fakeWorkspace();
        await pluginWith(workspace).activateSimilarNotesView();
        expect(state.leaves).toHaveLength(1);
        expect(state.collapsed).toBe(false);
        expect(state.shown).toBe(state.leaves[0]);
    });

    test("another press opens the same view again after the sidebar was closed", async () => {
        const { state, workspace } = fakeWorkspace();
        const plugin = pluginWith(workspace);
        await plugin.activateSimilarNotesView();
        state.collapsed = true;
        state.shown = null;
        await plugin.activateSimilarNotesView();
        expect(state.leaves).toHaveLength(1);
        expect(state.collapsed).toBe(false);
        expect(state.shown).toBe(state.leaves[0]);
    });

    test("does nothing when there is no right sidebar", async () => {
        const { state, workspace } = fakeWorkspace(false);
        await pluginWith(workspace).activateSimilarNotesView();
        expect(state).toEqual({ collapsed: true, leaves: [], shown: null });
    });
});
