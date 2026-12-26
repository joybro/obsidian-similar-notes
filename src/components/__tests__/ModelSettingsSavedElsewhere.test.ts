import { deviceStorage } from "@/__mocks__/deviceStorage";
import { describe, expect, it, vi } from "vitest";
import { SettingsService, type SimilarNotesSettings } from "@/application/SettingsService";
import { ModelSettingsSection } from "../ModelSettingsSection";

vi.mock("obsidian");
vi.mock("../LoadModelModal", () => ({
    LoadModelModal: class {
        open() {}
    },
}));

type Row = { id?: string; name?: string; render: (setting: unknown) => void };

// One settings tab session: the section object lives as long as the tab, and
// each draw (opening the tab, or a rerender) rebuilds its rows.
async function openSettingsTab(initial: Partial<SimilarNotesSettings>) {
    let saved: Partial<SimilarNotesSettings> = { ...initial };
    const settingsService = new SettingsService({
        app: deviceStorage(),
        loadData: async () => saved,
        saveData: async (value: SimilarNotesSettings) => {
            saved = JSON.parse(JSON.stringify(value)) as SimilarNotesSettings;
        },
    } as never);
    await settingsService.load();
    const section = new ModelSettingsSection({
        plugin: { changeModel: async () => {} } as never,
        settingsService,
        app: {} as never,
        rerender: vi.fn(),
    });

    let flipGpu: ((v: boolean) => void) | undefined;
    // Draw the tab and read what it shows: the GPU toggle and the Apply button.
    const draw = () => {
        const rows = section
            .getDefinitionGroups()
            .flatMap((g) => ("items" in g ? g.items : [])) as Row[];
        const shown = { gpu: undefined as boolean | undefined, applyDisabled: undefined as boolean | undefined };
        const toggle = {
            setValue: (v: boolean) => ((shown.gpu = v), toggle),
            onChange: (cb: (v: boolean) => void) => ((flipGpu = cb), toggle),
        };
        const gpuSetting = {
            setName: () => gpuSetting,
            setDesc: () => gpuSetting,
            addToggle: (cb: (t: typeof toggle) => void) => (cb(toggle), gpuSetting),
        };
        rows.find((r) => r.id === "builtin:Use GPU acceleration")?.render(gpuSetting);
        const button = {
            setButtonText: () => button,
            setDisabled: (d: boolean) => ((shown.applyDisabled = d), button),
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
        return shown;
    };
    return { draw, settingsService, flipGpu: (v: boolean) => flipGpu?.(v) };
}

describe("model settings after a setting is saved outside the tab", () => {
    it("shows the GPU setting the GPU failure dialog saved, with nothing to apply", async () => {
        const { draw, settingsService } = await openSettingsTab({
            modelProvider: "builtin",
            modelId: "sentence-transformers/all-MiniLM-L6-v2",
            useGPU: true,
        });
        expect(draw()).toEqual({ gpu: true, applyDisabled: true });

        // "Yes, disable GPU" in the GPU failure dialog, while the tab is closed.
        await settingsService.update({ useGPU: false });

        expect(draw()).toEqual({ gpu: false, applyDisabled: true });
    });

    it("keeps the user's own unapplied edit when another setting is saved", async () => {
        const { draw, settingsService, flipGpu } = await openSettingsTab({
            modelProvider: "builtin",
            modelId: "sentence-transformers/all-MiniLM-L6-v2",
            useGPU: true,
        });
        draw();
        flipGpu(false);
        expect(draw()).toEqual({ gpu: false, applyDisabled: false });

        await settingsService.update({ modelId: "Xenova/bge-small-en-v1.5" });

        expect(draw()).toEqual({ gpu: false, applyDisabled: false });
    });
});
