import { deviceStorage } from "@/__mocks__/deviceStorage";
import { describe, it, expect, vi } from "vitest";

vi.mock("obsidian", () => ({
    Platform: { isMobileApp: false },
}));

import { SettingsService } from "../SettingsService";
import { shouldExcludeFile } from "@/utils/folderExclusion";

describe("SettingsService while a rule is typed", () => {
    const start = async (data: object) => {
        let disk = data;
        const plugin = {
            app: deviceStorage(),
            loadData: vi.fn(async () => disk),
            saveData: vi.fn(async (value: object) => { disk = JSON.parse(JSON.stringify(value)) as object; }),
        };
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

describe("SettingsService when another device changes the file (settings-file spec)", () => {
    type File = Record<string, unknown>;
    const start = async (data: File) => {
        const disk = { text: JSON.stringify(data) };
        const plugin = {
            app: deviceStorage(),
            loadData: vi.fn(async () => JSON.parse(disk.text) as File),
            saveData: vi.fn(async (value: object) => { disk.text = JSON.stringify(value); }),
        };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        const changes: File[] = [];
        svc.getNewSettingsObservable().subscribe((changed) => changes.push(changed));
        let rulesChanged = 0;
        svc.getRulesChangedElsewhere$().subscribe(() => rulesChanged++);
        const file = () => JSON.parse(disk.text) as File;
        const elsewhere = (changed: File) => { disk.text = JSON.stringify({ ...file(), ...changed }); };
        return { svc, plugin, changes, file, elsewhere, disk, rulesChanged: () => rulesChanged };
    };

    it("puts a changed rule in use and tells of it", async () => {
        const w = await start({ excludeFolderPatterns: [] });
        w.elsewhere({ excludeFolderPatterns: ["Private/"], sidebarResultCount: 7 });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get()).toMatchObject({ excludeFolderPatterns: ["Private/"], sidebarResultCount: 7 });
        expect(w.changes).toEqual([{ excludeFolderPatterns: ["Private/"], sidebarResultCount: 7, excludeFrontmatterRules: [] }]);
        expect(w.rulesChanged()).toBe(1);
        // Nothing new: nothing to tell.
        await w.svc.readChangesFromElsewhere();
        expect(w.changes).toHaveLength(1);
    });

    it("a save here keeps what changed elsewhere, also before Obsidian tells of it", async () => {
        const w = await start({ excludeFolderPatterns: [], showLinkButton: false });
        w.elsewhere({ excludeFolderPatterns: ["Private/"] });
        await w.svc.update({ usageStats: { daily: {}, total: { tokens: 5, requestCount: 1, firstUseDate: "" } } });
        expect(w.file()).toMatchObject({ excludeFolderPatterns: ["Private/"], usageStats: { total: { tokens: 5 } } });
        expect(w.svc.get().excludeFolderPatterns).toEqual(["Private/"]);
        expect(w.rulesChanged()).toBe(1);
    });

    it("the same setting changed on both: the one written last stays", async () => {
        const w = await start({ sidebarResultCount: 10 });
        w.elsewhere({ sidebarResultCount: 7 });
        await w.svc.update({ sidebarResultCount: 3 });
        expect(w.file()).toMatchObject({ sidebarResultCount: 3 });
        expect(w.svc.get().sidebarResultCount).toBe(3);
        w.elsewhere({ sidebarResultCount: 8 });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().sidebarResultCount).toBe(8);
    });

    it("what this device wrote itself is not a change from elsewhere", async () => {
        const w = await start({ excludeFolderPatterns: [] });
        await w.svc.update({ excludeFolderPatterns: ["Private/"], sidebarResultCount: 3 });
        w.svc.settleRules();
        await w.svc.save();
        w.changes.length = 0;
        await w.svc.readChangesFromElsewhere();
        expect(w.changes).toEqual([]);
        expect(w.rulesChanged()).toBe(0);
    });

    it("a save here leaves Obsidian nothing to tell of when the file's time is later than the save (Android)", async () => {
        // Obsidian 1.16.2: a save notes the time it began, a read the file's time, and a file later than that was changed elsewhere.
        const time = { file: 0, noted: 0 };
        let text = "{}";
        const plugin = {
            app: deviceStorage(),
            loadData: async () => { time.noted = time.file; return JSON.parse(text) as File; },
            saveData: async (value: object) => { time.noted = time.file + 100; time.file = time.noted + 20; text = JSON.stringify(value); },
        };
        const svc = new SettingsService(plugin as never);
        await svc.load();
        await svc.update({ excludeFolderPatterns: ["Priv"] });
        expect(time.file).toBeGreaterThan(0);
        expect(time.noted).toBe(time.file);
        expect(svc.isTypingHere()).toBe(true);
        svc.settleRules();
        expect(svc.isTypingHere()).toBe(false);
    });

    it("another setting changed elsewhere does not count as a rule", async () => {
        const w = await start({ sidebarResultCount: 7 });
        w.elsewhere({ sidebarResultCount: 8 });
        await w.svc.readChangesFromElsewhere();
        expect(w.changes).toEqual([{ sidebarResultCount: 8 }]);
        expect(w.rulesChanged()).toBe(0);
    });

    it("a rule finished here is written over one that came in while it was typed", async () => {
        const w = await start({ excludeFolderPatterns: [] });
        await w.svc.update({ excludeFolderPatterns: ["Mine/"] });
        w.elsewhere({ excludeFolderPatterns: ["Theirs/"] });
        w.svc.settleRules();
        await w.svc.save();
        expect(w.file()).toMatchObject({ excludeFolderPatterns: ["Mine/"] });
        expect(w.svc.get().excludeFolderPatterns).toEqual(["Mine/"]);
    });

    it("a rule finished here goes to the file at once, not with some later save", async () => {
        const w = await start({ excludeFolderPatterns: [] });
        await w.svc.update({ excludeFolderPatterns: ["Mine/"] });
        w.elsewhere({ excludeFolderPatterns: ["Theirs/"] });
        w.svc.settleRules();
        await vi.waitFor(() => expect(w.file()).toMatchObject({ excludeFolderPatterns: ["Mine/"] }));
    });

    it("the rule added for a renamed folder is written over a list that came in meanwhile", async () => {
        const w = await start({ excludeFolderPatterns: ["Private/"] });
        w.elsewhere({ excludeFolderPatterns: ["Private/", "Theirs/"], sidebarResultCount: 7 });
        await w.svc.followRename("Private", "Personal");
        expect(w.file()).toMatchObject({ excludeFolderPatterns: ["Private/", "Personal/"], sidebarResultCount: 7 });
    });

    it("a setting that is gone from the file has its default again", async () => {
        const w = await start({ sidebarResultCount: 7 });
        w.disk.text = "{}";
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().sidebarResultCount).toBe(10);
    });

    it("a model applied elsewhere stays in the file and is not used here", async () => {
        const w = await start({ modelProvider: "builtin", modelId: "a", ollamaUrl: "http://localhost:11434" });
        w.elsewhere({ modelProvider: "openai", openaiApiKey: "k", ollamaUrl: undefined });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get()).toMatchObject({ modelProvider: "builtin", ollamaUrl: "http://localhost:11434" });
        expect(w.svc.get().openaiApiKey).toBeUndefined();
        expect(w.changes).toEqual([]);
        await w.svc.update({ showLinkButton: true });
        expect(w.file()).toMatchObject({ modelProvider: "openai", openaiApiKey: "k", showLinkButton: true });
        expect(w.file()).not.toHaveProperty("ollamaUrl");
        await w.svc.load();
        expect(w.svc.get().modelProvider).toBe("builtin");
    });

    it("a model applied here after that is the one that stays in the file", async () => {
        const w = await start({ modelProvider: "builtin" });
        w.elsewhere({ modelProvider: "openai", openaiModel: "m" });
        await w.svc.update({ modelProvider: "gemini" });
        expect(w.file()).toMatchObject({ modelProvider: "gemini", openaiModel: "m" });
        await w.svc.update({ showLinkButton: true });
        expect(w.file()).toMatchObject({ modelProvider: "gemini" });
    });

    it("a GPU turned off after it failed here leaves the one in the file alone, also when it changes at that moment", async () => {
        const w = await start({ modelProvider: "builtin", useGPU: false });
        w.elsewhere({ useGPU: true });
        await w.svc.update({ useGPU: false });
        expect(w.svc.get().useGPU).toBe(false);
        expect(w.file()).toMatchObject({ useGPU: true });
    });

    it("a Gemini key replaced elsewhere is taken over", async () => {
        const w = await start({ modelProvider: "gemini", geminiApiKey: "old" });
        w.elsewhere({ geminiApiKey: "new" });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().geminiApiKey).toBe("new");
    });

    it("the rules stay while one is typed here", async () => {
        const w = await start({ excludeFolderPatterns: ["Private/"] });
        await w.svc.update({ excludeFolderPatterns: ["Priv"] });
        w.elsewhere({ excludeFolderPatterns: [], excludeRegexPatterns: ["x"] });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get()).toMatchObject({ excludeFolderPatterns: ["Priv"], excludeRegexPatterns: [], rulesBeforeTyping: { excludeFolderPatterns: ["Private/"] } });
        w.svc.settleRules();
        await w.svc.save();
        expect(w.file()).toMatchObject({ excludeFolderPatterns: ["Priv"], excludeRegexPatterns: [] });
        expect(w.file()).not.toHaveProperty("rulesBeforeTyping");
        w.elsewhere({ excludeFolderPatterns: ["New/"] });
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().excludeFolderPatterns).toEqual(["New/"]);
    });

    it("a file that cannot be read, or is not there, changes nothing", async () => {
        const w = await start({ sidebarResultCount: 7 });
        const whole = w.disk.text;
        w.disk.text = whole.slice(0, 5);
        await w.svc.readChangesFromElsewhere();
        w.disk.text = "null";
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().sidebarResultCount).toBe(7);
        expect(w.changes).toEqual([]);
    });

    it("a change whose save failed is written by the next save", async () => {
        const w = await start({ sidebarResultCount: 7 });
        w.plugin.saveData.mockRejectedValueOnce(new Error("disk full"));
        await expect(w.svc.update({ sidebarResultCount: 3 })).rejects.toThrow("disk full");
        await w.svc.readChangesFromElsewhere();
        expect(w.svc.get().sidebarResultCount).toBe(3);
        await w.svc.update({ showLinkButton: true });
        expect(w.file()).toMatchObject({ sidebarResultCount: 3, showLinkButton: true });
    });
});
