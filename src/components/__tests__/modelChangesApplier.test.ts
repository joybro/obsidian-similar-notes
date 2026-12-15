import { describe, expect, it, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { applyModelChanges } from "../modelChangesApplier";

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
// The model info lookup is the only request before saving: make it fail
// the way an unreachable server URL does.
vi.mock("@/utils/requestWithTimeout", () => ({
    requestUrlWithTimeout: async () => {
        throw new Error("net::ERR_CONNECTION_REFUSED");
    },
}));

describe("Continue when the model info lookup fails", () => {
    it.each([
        ["ollama", { tempOllamaUrl: "http://wrong-host:11434", tempOllamaModel: "nomic-embed-text" }],
        ["builtin", { tempModelId: "missing/model" }],
    ] as const)("still saves the %s settings and loads the model", async (provider, temp) => {
        let saved: Partial<SimilarNotesSettings> = { modelProvider: "builtin", modelId: "old/model" };
        const settingsService = {
            update: async (data: Partial<SimilarNotesSettings>) => {
                saved = { ...saved, ...data };
            },
        };
        const changeModel = vi.fn(async () => {});
        const onComplete = vi.fn();
        confirm = undefined;

        await applyModelChanges({
            plugin: { changeModel } as never,
            settingsService: settingsService as never,
            app: {} as never,
            settings: saved as SimilarNotesSettings,
            tempModelProvider: provider,
            ...temp,
            onComplete,
        });
        await confirm?.();

        expect(saved.modelProvider).toBe(provider);
        expect(saved.cachedModelInfo).toBeUndefined();
        if (provider === "ollama") expect(saved.ollamaUrl).toBe("http://wrong-host:11434");
        else expect(saved.modelId).toBe("missing/model");
        // The load is what reports a wrong URL or model to the user.
        expect(changeModel).toHaveBeenCalledTimes(1);
        expect(onComplete).toHaveBeenCalledTimes(1);
    });
});
