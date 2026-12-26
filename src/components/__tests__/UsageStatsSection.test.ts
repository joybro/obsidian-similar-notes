import { deviceStorage } from "@/__mocks__/deviceStorage";
import { describe, expect, it } from "vitest";
import { Setting } from "obsidian";
import { SettingsService, type UsageStats } from "@/application/SettingsService";
import { localDateKey } from "@/utils/localDate";
import { UsageStatsSection } from "../UsageStatsSection";

type Row = { name: string; render: (setting: Setting) => void };

function stats(tokens: number): UsageStats {
    return {
        daily: { [localDateKey(new Date())]: { tokens, requestCount: 1 } },
        total: { tokens, requestCount: 1, firstUseDate: "2026-01-01" },
    };
}

async function makeService(): Promise<SettingsService> {
    let file: object = { usageStats: stats(100), openaiPricePerMillionTokens: 1 };
    const service = new SettingsService({
        app: deviceStorage(),
        loadData: async () => file,
        saveData: async (settings: object) => { file = structuredClone(settings); },
    } as never);
    await service.load();
    return service;
}

function row(section: UsageStatsSection, name: string): Row {
    const found = (section.getDefinitionGroup().items as unknown as Row[])
        .find((item) => item.name === name);
    if (!found) throw new Error(`no row ${name}`);
    return found;
}

describe("UsageStatsSection", () => {
    // Obsidian 1.13+ keeps the definitions it was given and draws their rows
    // again when the settings tab is reopened, without asking for new ones.
    it("draws the token usage recorded after the definitions were built", async () => {
        const settingsService = await makeService();
        const section = new UsageStatsSection({ settingsService, onRender: () => undefined });
        const usageRow = row(section, "Token usage");

        await settingsService.update({ usageStats: stats(5000) });

        const setting = new Setting(document.createElement("div"));
        usageRow.render(setting);
        expect(setting.descEl.textContent).toContain("Total: 5,000 tokens");
    });

    it("draws the price saved after the definitions were built", async () => {
        const settingsService = await makeService();
        const section = new UsageStatsSection({ settingsService, onRender: () => undefined });
        const priceRow = row(section, "Price per 1M tokens");
        const usageRow = row(section, "Token usage");

        await settingsService.update({ openaiPricePerMillionTokens: 2 });

        let shownPrice: string | undefined;
        const priceSetting = new Setting(document.createElement("div"));
        priceSetting.addText = (callback) => {
            const inputEl = document.createElement("input");
            const text = {
                inputEl,
                setPlaceholder: () => text,
                setValue: (value: string) => ((shownPrice = value), text),
                onChange: () => text,
            };
            callback(text as never);
            return priceSetting;
        };
        priceRow.render(priceSetting);
        expect(shownPrice).toBe("2");

        const usageSetting = new Setting(document.createElement("div"));
        usageRow.render(usageSetting);
        expect(usageSetting.descEl.textContent).toContain("Total: 100 tokens (~$0.0002)");
    });
});
