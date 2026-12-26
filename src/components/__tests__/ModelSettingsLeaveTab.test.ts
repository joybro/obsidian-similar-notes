import { deviceStorage } from "@/__mocks__/deviceStorage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApiState } from "obsidian";
import { SettingsService, type SimilarNotesSettings } from "@/application/SettingsService";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import type MainPlugin from "../../main";
import { SimilarNotesSettingTab } from "../SimilarNotesSettingTab";

vi.mock("../LoadModelModal", () => ({
    LoadModelModal: class {
        open() {}
    },
}));

type Row = { id?: string; name?: string; render: (setting: unknown) => void };

const saved = {
    modelProvider: "openai",
    openaiUrl: "https://api.openai.com/v1",
    openaiApiKey: "sk-saved",
    openaiModel: "text-embedding-3-small",
    geminiApiKey: "",
    geminiModel: "gemini-embedding-001",
} as unknown as SimilarNotesSettings;

async function makeTab(overrides: Partial<SimilarNotesSettings> = {}) {
    const settingsService = new SettingsService({
        app: deviceStorage(),
        loadData: async () => ({ ...saved, ...overrides }),
        saveData: async () => undefined,
    } as never);
    await settingsService.load();
    const plugin = {
        app: {
            vault: { getMarkdownFiles: () => [], getFileByPath: () => null },
            metadataCache: { getFileCache: () => null },
        },
        manifest: { version: "0.0.0-test" },
        changeModel: async () => {},
        settleTypedRules: () => undefined,
    } as unknown as MainPlugin;
    const tab = new SimilarNotesSettingTab(plugin, settingsService);
    tab.setModelService({
        getDownloadProgress$: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
        getModelError$: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
        supportsUsageTracking: () => false,
    } as unknown as EmbeddingService);
    return tab;
}

// One render of the tab the way Obsidian draws it: rows rebuilt from the definitions.
function draw(tab: SimilarNotesSettingTab) {
    const rows = tab
        .getSettingDefinitions()
        .flatMap((g) => ("items" in g ? g.items : [])) as unknown as Row[];
    const state = { disabled: false };
    const button = {
        setButtonText: () => button,
        setDisabled: (d: boolean) => ((state.disabled = d), button),
        setCta: () => button,
        removeCta: () => button,
        onClick: () => button,
    };
    const applySetting = {
        setName: () => applySetting,
        setDesc: () => applySetting,
        addButton: (cb: (b: typeof button) => void) => (cb(button), applySetting),
    };
    rows.find((r) => r.name === "Apply model changes")?.render(applySetting);

    // Renders a text row, returns the value it shows, and optionally types into it.
    const field = (rowName: string, typed?: string) => {
        let shown: string | undefined;
        let onChange: ((value: string) => void) | undefined;
        const text = {
            inputEl: document.createElement("input"),
            setPlaceholder: () => text,
            setValue: (v: string) => ((shown = v), text),
            onChange: (cb: (value: string) => void) => ((onChange = cb), text),
        };
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addText: (cb: (t: typeof text) => void) => (cb(text), setting),
        };
        rows.find((r) => r.id === `openai:${rowName}`)?.render(setting);
        if (typed !== undefined) onChange?.(typed);
        return shown;
    };
    return { applyDisabled: () => state.disabled, field };
}

describe("Unapplied model edits when leaving the settings tab", () => {
    beforeEach(() => {
        mockApiState.version = "1.13.0";
    });
    afterEach(() => {
        mockApiState.version = "1.12.0";
    });

    it("a re-render inside the tab keeps the typed key and Apply Changes on", async () => {
        const tab = await makeTab();
        const first = draw(tab);
        first.field("API key", "sk-typed");
        expect(first.applyDisabled()).toBe(false);

        const again = draw(tab);
        expect(again.field("API key")).toBe("sk-typed");
        expect(again.applyDisabled()).toBe(false);
    });

    it("leaving the tab drops the typed key: reopening shows the saved key with Apply Changes off", async () => {
        const tab = await makeTab();
        const first = draw(tab);
        first.field("API key", "sk-typed");
        expect(first.applyDisabled()).toBe(false);

        tab.hide();

        const reopened = draw(tab);
        expect(reopened.field("API key")).toBe("sk-saved");
        expect(reopened.applyDisabled()).toBe(true);
    });

    it("rows Obsidian already holds show the saved provider after leaving the tab", async () => {
        // Obsidian 1.13+ redraws the definitions it holds when the tab opens again.
        const tab = await makeTab();
        const held = tab
            .getSettingDefinitions()
            .flatMap((g) => ("items" in g ? g.items : [])) as unknown as Row[];
        draw(tab).field("API key", "sk-typed");

        tab.hide();

        let provider: string | undefined;
        const dropdown = {
            addOption: () => dropdown,
            setValue: (v: string) => ((provider = v), dropdown),
            onChange: () => dropdown,
        };
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addDropdown: (cb: (d: typeof dropdown) => void) => (cb(dropdown), setting),
        };
        held.find((r) => r.name === "Model provider")?.render(setting);
        expect(provider).toBe("openai");
    });

    it("leaving the tab asks Obsidian 1.13+ to rebuild the rows it holds", async () => {
        const tab = await makeTab();
        const before = (tab as unknown as { updateCalls: number }).updateCalls;
        tab.hide();
        expect((tab as unknown as { updateCalls: number }).updateCalls).toBe(before + 1);
    });

    it("leaving the tab drops a typed Max tokens limit too", async () => {
        const tab = await makeTab({ openaiModel: "local-embedding-model", openaiMaxTokens: 256 });
        const first = draw(tab);
        first.field("Max tokens", "512");
        expect(first.applyDisabled()).toBe(false);

        tab.hide();

        const reopened = draw(tab);
        expect(reopened.field("Max tokens")).toBe("256");
        expect(reopened.applyDisabled()).toBe(true);
    });
});
