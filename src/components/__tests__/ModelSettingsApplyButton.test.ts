import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { ModelSettingsSection } from "../ModelSettingsSection";

vi.mock("obsidian");

// The section's private pieces this test drives: the provider rows and the Apply button.
type SectionInternals = {
    tempModelProvider?: "builtin" | "ollama" | "openai" | "gemini";
    applyButton?: unknown;
    getProviderSettingRows(settings: SimilarNotesSettings): {
        id?: string;
        render: (setting: unknown) => void;
    }[];
};

function typeInto(provider: "openai" | "gemini", rowName: string, value: string) {
    const settings = {
        modelProvider: provider,
        openaiUrl: "https://api.openai.com/v1",
        openaiApiKey: "",
        openaiModel: "text-embedding-3-small",
        geminiApiKey: "",
        geminiModel: "gemini-embedding-001",
    } as unknown as SimilarNotesSettings;
    const section = new ModelSettingsSection({
        plugin: {} as never,
        settingsService: {
            get: () => settings,
            getNewSettingsObservable: () => new Subject(),
            update: vi.fn(),
        } as never,
        app: {} as never,
        rerender: vi.fn(),
    }) as unknown as SectionInternals;
    const button = {
        setButtonText: vi.fn().mockReturnThis(),
        setDisabled: vi.fn().mockReturnThis(),
        setCta: vi.fn().mockReturnThis(),
        removeCta: vi.fn().mockReturnThis(),
    };
    section.tempModelProvider = provider;
    section.applyButton = button;

    let onChange: ((value: string) => void) | undefined;
    const text = {
        inputEl: document.createElement("input"),
        setPlaceholder: () => text,
        setValue: () => text,
        onChange: (cb: (value: string) => void) => {
            onChange = cb;
            return text;
        },
    };
    const setting = {
        setName: () => setting,
        setDesc: () => setting,
        addText: (cb: (t: typeof text) => void) => {
            cb(text);
            return setting;
        },
    };
    const row = section.getProviderSettingRows(settings).find((r) => r.id === `${provider}:${rowName}`);
    expect(row, rowName).toBeDefined();
    row?.render(setting);
    onChange?.(value);
    return button;
}

describe("Apply button follows typed provider fields", () => {
    it.each([
        ["openai", "API key", "sk-test"],
        ["openai", "Server URL", "http://localhost:1234/v1"],
        ["gemini", "API key", "AIza-test"],
    ] as const)("%s %s: typing enables Apply", (provider, rowName, value) => {
        const button = typeInto(provider, rowName, value);
        expect(button.setDisabled).toHaveBeenLastCalledWith(false);
        expect(button.setCta).toHaveBeenCalled();
    });
});
