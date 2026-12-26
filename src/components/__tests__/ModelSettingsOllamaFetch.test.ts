import { deviceStorage } from "@/__mocks__/deviceStorage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OllamaClient } from "@/adapter/ollama";
import { SettingsService, type SimilarNotesSettings } from "@/application/SettingsService";
import { ModelSettingsSection } from "../ModelSettingsSection";

vi.mock("obsidian");
vi.mock("../LoadModelModal", () => ({
    LoadModelModal: class {
        open() {}
    },
}));

type Row = { id?: string; render: (setting: unknown) => void };

// Obsidian draws every row of the tab, also the ones `visible` hides: render
// the first Ollama row the way it does and count the model list requests.
async function drawOllamaRows(initial: Partial<SimilarNotesSettings>): Promise<number> {
    const settingsService = new SettingsService({
        app: deviceStorage(),
        loadData: async () => initial,
        saveData: async () => {},
    } as never);
    await settingsService.load();
    const section = new ModelSettingsSection({
        plugin: { changeModel: async () => {} } as never,
        settingsService,
        app: {} as never,
        rerender: vi.fn(),
    });
    const list = vi
        .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
        .mockResolvedValue([]);
    const rows = section.getDefinitionGroups().flatMap((g) => ("items" in g ? g.items : [])) as Row[];
    const text = { setPlaceholder: () => text, setValue: () => text, onChange: () => text };
    const setting = {
        setName: () => setting,
        setDesc: () => setting,
        addText: (cb: (t: typeof text) => void) => (cb(text), setting),
    };
    vi.useFakeTimers();
    rows.find((r) => r.id === "ollama:Server URL")?.render(setting);
    await vi.runAllTimersAsync();
    return list.mock.calls.length;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("the Ollama model list request when the settings tab is drawn", () => {
    it("is not sent while another provider is selected", async () => {
        expect(await drawOllamaRows({ modelProvider: "openai", openaiModel: "m" })).toBe(0);
    });

    it("(control) is sent when Ollama is the selected provider", async () => {
        expect(await drawOllamaRows({ modelProvider: "ollama", ollamaModel: "bge-m3" })).toBe(1);
    });
});
