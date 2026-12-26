import { deviceStorage } from "@/__mocks__/deviceStorage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsService, type SimilarNotesSettings } from "@/application/SettingsService";
import { ModelSettingsSection } from "../ModelSettingsSection";

vi.mock("obsidian");
let confirm: (() => Promise<void>) | undefined;
vi.mock("../LoadModelModal", () => ({
    LoadModelModal: class {
        constructor(_app: unknown, _message: string, onContinue: () => Promise<void>) {
            confirm = onContinue;
        }
        open() {}
    },
}));

type Row = { id?: string; name?: string; render: (setting: unknown) => void };

const settings = {
    modelProvider: "openai",
    openaiUrl: "https://api.openai.com/v1",
    openaiApiKey: "",
    openaiModel: "text-embedding-3-small",
    geminiApiKey: "",
    geminiModel: "gemini-embedding-001",
} as unknown as SimilarNotesSettings;

// A button that keeps its real state (disabled, click handler) instead of recording calls.
function fakeButton() {
    const state = { disabled: false, text: "", click: undefined as undefined | (() => unknown) };
    const button = {
        state,
        setButtonText: (t: string) => ((state.text = t), button),
        setDisabled: (d: boolean) => ((state.disabled = d), button),
        setCta: () => button,
        removeCta: () => button,
        onClick: (cb: () => unknown) => ((state.click = cb), button),
    };
    return button;
}

// Render the section the way the settings tab does (Apply row drawn once, before typing).
async function renderSection(overrides: Partial<SimilarNotesSettings> = {}) {
    let saved: Partial<SimilarNotesSettings> = { ...settings, ...overrides };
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
    // The rows the settings tab draws (temp state initialised from saved settings).
    const drawRows = () =>
        section.getDefinitionGroups().flatMap((g) => ("items" in g ? g.items : [])) as Row[];
    let rows = drawRows();
    const button = fakeButton();
    const apply = { desc: "" };
    const applySetting = {
        setName: () => applySetting,
        setDesc: (d: string) => ((apply.desc = d), applySetting),
        addButton: (cb: (b: typeof button) => void) => (cb(button), applySetting),
    };
    rows.find((r) => r.name === "Apply model changes")?.render(applySetting);

    const type = (rowName: string, value: string) => {
        let onChange: ((value: string) => void) | undefined;
        const text = {
            inputEl: document.createElement("input"),
            setPlaceholder: () => text,
            setValue: () => text,
            onChange: (cb: (value: string) => void) => ((onChange = cb), text),
        };
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addText: (cb: (t: typeof text) => void) => (cb(text), setting),
        };
        rows.find((r) => r.id === `openai:${rowName}`)?.render(setting);
        onChange?.(value);
    };
    // Pick in the Model dropdown; the tab then redraws its rows.
    const pickModel = (value: string) => {
        let onChange: ((value: string) => void) | undefined;
        const dropdown = {
            addOption: () => dropdown,
            setValue: () => dropdown,
            onChange: (cb: (value: string) => void) => ((onChange = cb), dropdown),
        };
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addDropdown: (cb: (d: typeof dropdown) => void) => (cb(dropdown), setting),
        };
        rows.find((r) => r.id === "openai:Model")?.render(setting);
        onChange?.(value);
        rows = drawRows();
    };
    return { button, apply, type, pickModel, settingsService, saved: () => saved };
}

describe("Apply Changes click after typing a provider field", () => {
    beforeEach(() => {
        confirm = undefined;
    });

    it("clicking the enabled button applies the typed key", async () => {
        const { button, type, saved } = await renderSection();
        expect(button.state.disabled).toBe(true);
        type("API key", "sk-test");
        expect(button.state.disabled).toBe(false);
        await button.state.click?.();
        expect(saved().openaiApiKey).toBe("");
        expect(confirm).toBeTypeOf("function");
        await confirm?.();
        expect(saved().openaiApiKey).toBe("sk-test");
    });

    it("the description follows the button state when typing and reverting", async () => {
        const { apply, button, type } = await renderSection();
        expect(apply.desc).toMatch(/^No changes to apply/);
        type("API key", "sk-test");
        expect(apply.desc).toMatch(/^Apply the selected model configuration/);
        type("API key", "");
        expect(button.state.disabled).toBe(true);
        expect(apply.desc).toMatch(/^No changes to apply/);
    });

    it("a click with nothing changed does not apply", async () => {
        const { button } = await renderSection();
        await button.state.click?.();
        expect(confirm).toBeUndefined();
    });

    it("clears the saved custom token limit when the empty field is confirmed", async () => {
        const { button, type, settingsService, saved } = await renderSection({
            openaiModel: "local-embedding-model",
            openaiMaxTokens: 256,
        });
        expect(button.state.disabled).toBe(true);
        type("Max tokens", "");
        expect(button.state.disabled).toBe(false);
        await button.state.click?.();
        expect(saved().openaiMaxTokens).toBe(256);
        expect(confirm).toBeTypeOf("function");
        await confirm?.();
        expect(saved()).not.toHaveProperty("openaiMaxTokens");
        await settingsService.load();
        expect(settingsService.get().openaiMaxTokens).toBeUndefined();
    });

    it.each([
        ["the smallest limit", "1", 1],
        ["a new limit", "512", 512],
    ])("saves %s typed into Max tokens when confirmed", async (_label, value, expected) => {
        const { apply, button, type, settingsService, saved } = await renderSection({
            openaiModel: "local-embedding-model",
            openaiMaxTokens: 256,
        });
        type("Max tokens", value);
        expect(button.state.disabled).toBe(false);
        expect(apply.desc).toMatch(/^Apply the selected model configuration/);
        await button.state.click?.();
        expect(saved().openaiMaxTokens).toBe(256);
        expect(confirm).toBeTypeOf("function");
        await confirm?.();
        expect(saved().openaiMaxTokens).toBe(expected);
        await settingsService.load();
        expect(settingsService.get().openaiMaxTokens).toBe(expected);
    });

    it.each([
        ["text that is not a number", "abc"],
        ["zero", "0"],
        ["a negative number", "-5"],
        ["the saved number", "256"],
    ])("keeps Apply Changes off for %s in Max tokens", async (_label, value) => {
        const { apply, button, type } = await renderSection({
            openaiModel: "local-embedding-model",
            openaiMaxTokens: 256,
        });
        type("Max tokens", value);
        expect(button.state.disabled).toBe(true);
        expect(apply.desc).toMatch(/^No changes to apply/);
        await button.state.click?.();
        expect(confirm).toBeUndefined();
    });

    it("keeps Apply Changes off when an empty Max tokens field has nothing saved", async () => {
        const { button, type } = await renderSection({ openaiModel: "local-embedding-model" });
        type("Max tokens", "");
        expect(button.state.disabled).toBe(true);
    });

    it("keeps Apply Changes off for a Max tokens edit hidden by going back to the listed model", async () => {
        const { apply, button, type, pickModel } = await renderSection({ openaiMaxTokens: 256 });
        pickModel("custom");
        type("Max tokens", "512");
        expect(button.state.disabled).toBe(false);
        pickModel("text-embedding-3-small");
        expect(button.state.disabled).toBe(true);
        expect(apply.desc).toMatch(/^No changes to apply/);
        await button.state.click?.();
        expect(confirm).toBeUndefined();
    });

    it.each(["", "512"])("keeps the saved limit when a listed model is applied after typing '%s'", async (value) => {
        const { button, type, pickModel, saved } = await renderSection({
            openaiModel: "local-embedding-model",
            openaiMaxTokens: 256,
        });
        type("Max tokens", value);
        pickModel("text-embedding-3-large");
        expect(button.state.disabled).toBe(false);
        await button.state.click?.();
        await confirm?.();
        expect(saved().openaiModel).toBe("text-embedding-3-large");
        expect(saved().openaiMaxTokens).toBe(256);
    });
});
