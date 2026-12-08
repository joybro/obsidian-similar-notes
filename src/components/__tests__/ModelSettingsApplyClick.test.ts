import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { applyModelChanges } from "../modelChangesApplier";
import { ModelSettingsSection } from "../ModelSettingsSection";

vi.mock("obsidian");
vi.mock("../modelChangesApplier", () => ({ applyModelChanges: vi.fn() }));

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
function renderSection() {
    const section = new ModelSettingsSection({
        plugin: {} as never,
        settingsService: {
            get: () => settings,
            getNewSettingsObservable: () => new Subject(),
            update: vi.fn(),
        } as never,
        app: {} as never,
        rerender: vi.fn(),
    });
    // The rows the settings tab draws (temp state initialised from saved settings).
    const rows = section.getDefinitionGroups().flatMap((g) => ("items" in g ? g.items : [])) as Row[];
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
    return { button, apply, type };
}

describe("Apply Changes click after typing a provider field", () => {
    beforeEach(() => vi.mocked(applyModelChanges).mockClear());

    it("clicking the enabled button applies the typed key", async () => {
        const { button, type } = renderSection();
        expect(button.state.disabled).toBe(true);
        type("API key", "sk-test");
        expect(button.state.disabled).toBe(false);
        await button.state.click?.();
        expect(applyModelChanges).toHaveBeenCalledTimes(1);
        expect(vi.mocked(applyModelChanges).mock.calls[0][0]).toMatchObject({
            tempModelProvider: "openai",
            tempOpenaiApiKey: "sk-test",
        });
    });

    it("the description follows the button state", () => {
        const { apply, type } = renderSection();
        expect(apply.desc).toMatch(/^No changes to apply/);
        type("API key", "sk-test");
        expect(apply.desc).toMatch(/^Apply the selected model configuration/);
    });

    it("a click with nothing changed does not apply", async () => {
        const { button } = renderSection();
        await button.state.click?.();
        expect(applyModelChanges).not.toHaveBeenCalled();
    });
});
