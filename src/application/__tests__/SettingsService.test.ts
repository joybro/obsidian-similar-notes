import { deviceStorage } from "@/__mocks__/deviceStorage";
import { describe, it, expect, vi } from "vitest";

vi.mock("obsidian", () => ({
    Platform: { isMobileApp: false },
}));

import { SettingsService } from "../SettingsService";
import { shouldExcludeFile } from "@/utils/folderExclusion";

describe("SettingsService while a rule is typed", () => {
    const start = async (data: object) => {
        const plugin = { app: deviceStorage(), loadData: vi.fn().mockResolvedValue(data), saveData: vi.fn().mockResolvedValue(undefined) };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        const changes: object[] = [];
        svc.getNewSettingsObservable().subscribe((changed) => changes.push(changed));
        return { svc, plugin, changes };
    };

    it("keeps the rules from before the first key until they are settled", async () => {
        const { svc, changes } = await start({ excludeFolderPatterns: ["Private/"], excludeRegexPatterns: ["x"] });
        await svc.update({ excludeFolderPatterns: ["Privat"] });
        await svc.update({ excludeFolderPatterns: ["Priv"] });
        expect(svc.get().rulesBeforeTyping).toEqual({
            excludeFolderPatterns: ["Private/"], excludeFrontmatterRules: [], excludeRegexPatterns: ["x"],
        });
        changes.length = 0;
        expect(svc.settleRules()).toBe(true);
        expect(svc.get().rulesBeforeTyping).toBeUndefined();
        // The open note's list was found under the earlier rules.
        expect(changes).toEqual([{ excludeFolderPatterns: ["Priv"], excludeFrontmatterRules: [] }]);
        expect(svc.settleRules()).toBe(false);
        expect(changes).toHaveLength(1);
    });

    it("another setting starts no typing", async () => {
        const { svc } = await start({});
        await svc.update({ showLinkButton: true });
        expect(svc.settleRules()).toBe(false);
    });

    it("a renamed folder keeps its rule at once, without starting any typing", async () => {
        const { svc, plugin, changes } = await start({ excludeFolderPatterns: ["Private/"] });
        const done = svc.followRename("Private", "Personal");
        // The rename events of its notes come right after, in the same tick.
        expect(svc.get().excludeFolderPatterns).toEqual(["Private/", "Personal/"]);
        expect(await done).toEqual(["Personal/"]);
        expect(plugin.saveData.mock.lastCall?.[0]).toMatchObject({ excludeFolderPatterns: ["Private/", "Personal/"] });
        expect(changes).toEqual([{ excludeFolderPatterns: ["Private/", "Personal/"] }]);
        expect(svc.settleRules()).toBe(false);
    });

    it("a folder renamed while its rule is typed stays under the rule from before", async () => {
        const { svc } = await start({ excludeFolderPatterns: ["Private/"] });
        await svc.update({ excludeFolderPatterns: ["Priv"] });
        await svc.followRename("Private", "Personal");
        expect(svc.get().rulesBeforeTyping?.excludeFolderPatterns).toEqual(["Private/", "Personal/"]);
        expect(svc.get().excludeFolderPatterns).toEqual(["Priv"]);
    });

    it("a rename that no rule names saves nothing", async () => {
        const { svc, plugin, changes } = await start({ excludeFolderPatterns: ["Private/"] });
        expect(await svc.followRename("Work", "Job")).toEqual([]);
        expect(plugin.saveData).not.toHaveBeenCalled();
        expect(changes).toEqual([]);
    });

    it("does not write them to disk", async () => {
        const { svc, plugin } = await start({});
        await svc.update({ excludeFolderPatterns: ["Priv"] });
        expect(plugin.saveData.mock.lastCall?.[0]).not.toHaveProperty("rulesBeforeTyping");
    });
});

describe("SettingsService defaults (spec item 4)", () => {
    it.each([undefined, { noteDisplayMode: "title" }])("defaults the link button off and persists changes for %o", async (data) => {
        const plugin = {
            app: deviceStorage(),
            loadData: vi.fn().mockResolvedValue(data),
            saveData: vi.fn().mockResolvedValue(undefined),
        };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        expect(svc.get().showLinkButton).toBe(false);
        await svc.update({ showLinkButton: true });
        expect(plugin.saveData).toHaveBeenCalledWith(expect.objectContaining({ showLinkButton: true }));
    });
    it("defaults semanticLinkTrigger to ';;' when there is no saved data", async () => {
        const plugin = {
            app: deviceStorage(),
            loadData: vi.fn().mockResolvedValue(undefined),
            saveData: vi.fn().mockResolvedValue(undefined),
        };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        expect(svc.get().semanticLinkTrigger).toBe(";;");
    });

    // Excalidraw notes are ~all binary drawing data (base64 compressed JSON),
    // which can't be embedded and isn't meaningful to index. New installs
    // exclude the default Excalidraw/ folder out of the box (#46).
    it("excludes the Excalidraw/ folder by default", async () => {
        const plugin = {
            app: deviceStorage(),
            loadData: vi.fn().mockResolvedValue(undefined),
            saveData: vi.fn().mockResolvedValue(undefined),
        };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        const patterns = svc.get().excludeFolderPatterns;
        expect(
            shouldExcludeFile("Excalidraw/Monzo Web Crawler.md", patterns)
        ).toBe(true);
        // A normal note is still indexed.
        expect(shouldExcludeFile("Notes/Daily.md", patterns)).toBe(false);
    });
});
