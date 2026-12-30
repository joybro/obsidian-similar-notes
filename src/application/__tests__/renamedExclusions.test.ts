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

async function start() {
    let rename: (file: { path: string }, oldPath: string) => void = () => undefined;
    const app = Object.assign(deviceStorage(), {
        vault: { on: (_name: "rename", callback: typeof rename) => { rename = callback; return {}; } },
    });
    const plugin = { app, registerEvent: vi.fn(), loadData: async () => ({ excludeFolderPatterns: ["Private/"] }), saveData: async () => undefined };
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
