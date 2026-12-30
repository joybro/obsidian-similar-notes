import { beforeEach, expect, test, vi } from "vitest";
import { deviceStorage } from "@/__mocks__/deviceStorage";

const { notices } = vi.hoisted(() => ({ notices: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    Notice: class { constructor(message: string) { notices.push(message); } },
}));

import { followRenamedExclusions } from "../renamedExclusions";
import { SettingsService } from "../SettingsService";

beforeEach(() => { notices.length = 0; });

async function start(rule = "Private/", notes: string[] = []) {
    let rename: (file: { path: string; children?: [] }, oldPath: string) => void = () => undefined;
    const app = Object.assign(deviceStorage(), {
        vault: { getMarkdownFiles: () => notes.map((path) => ({ path })), on: (_name: "rename", callback: typeof rename) => { rename = callback; return {}; } },
    });
    const plugin = { app, registerEvent: vi.fn(), loadData: async () => ({ excludeFolderPatterns: [rule] }), saveData: async () => undefined };
    const settings = new SettingsService(plugin as never);
    await settings.load();
    followRenamedExclusions(plugin as never, settings);
    expect(plugin.registerEvent).toHaveBeenCalledTimes(1);
    return { settings, rename };
}

test("a renamed excluded folder is excluded by its new name in the same tick, and one notice names it", async () => {
    const { settings, rename } = await start();
    rename({ path: "Personal" }, "Private");
    expect(settings.get().excludeFolderPatterns).toEqual(["Private/", "Personal/"]);
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]).toContain('"Personal/"');
});

test("another rename says nothing", async () => {
    const { settings, rename } = await start();
    rename({ path: "Job" }, "Work");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(notices).toEqual([]);
    expect(settings.get().excludeFolderPatterns).toEqual(["Private/"]);
});

test.each([
    ["its notes have the new path already", "Work/ideas/Sub/a.md"],
    ["its notes still have the old path", "Work/drafts/Sub/a.md"],
])("a folder that only a wildcard excluded is named once it is not: %s", async (_name, note) => {
    const { settings, rename } = await start("**/drafts/**", [note]);
    rename({ path: "Work/ideas", children: [] }, "Work/drafts");
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]).toContain('add "Work/ideas/" to Path patterns');
    expect(settings.get().excludeFolderPatterns).toEqual(["**/drafts/**"]);
});

test.each([
    ["moved out of an excluded folder", "Archive/*/*", "Archive/Trip", "Trip", ["Trip/a.md"]],
    ["renamed, still matched", "**/draft*/**", "Work/drafts", "Work/draft", ["Work/draft/a.md"]],
    ["renamed, without notes", "**/drafts/**", "Work/drafts", "Work/ideas", ["Work/a.md", "Work/ideas 2/a.md"]],
    ["renamed, whose notes were not excluded", "**/drafts/*", "Work/drafts", "Work/ideas", ["Work/ideas/Sub/a.md"]],
])("nothing is said about a folder %s", async (_name, rule, from, to, notes) => {
    const { rename } = await start(rule, notes);
    rename({ path: to, children: [] }, from);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(notices).toEqual([]);
});

test("nothing is said about a note whose own name a wildcard matched", async () => {
    const { rename } = await start("**/_*", ["Work/todo.md"]);
    rename({ path: "Work/todo.md" }, "Work/_todo.md");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(notices).toEqual([]);
});
