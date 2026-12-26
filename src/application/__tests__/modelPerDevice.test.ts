import { deviceStorage } from "@/__mocks__/deviceStorage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import type { SimilarNotesSettings } from "../SettingsService";
import { SettingsService } from "../SettingsService";

type File = Partial<SimilarNotesSettings>;

vi.mock("obsidian", () => ({ Platform: { isMobileApp: false } }));

const setMobile = (mobile: boolean) => { (Platform as { isMobileApp: boolean }).isMobileApp = mobile; };
const setDatabases = (names: string[]) =>
    vi.stubGlobal("indexedDB", { databases: async () => names.map((name) => ({ name, version: 1 })) });

/** Devices that share one settings file, as with a sync tool. Each keeps its own local storage. */
function vault(file: File | null) {
    const shared = { file };
    const device = () => {
        const app = { appId: "v", ...deviceStorage() };
        const plugin = {
            app,
            loadData: async () => structuredClone(shared.file),
            saveData: async (data: File) => { shared.file = JSON.parse(JSON.stringify(data)) as File; },
        };
        return async () => {
            const service = new SettingsService(plugin as never);
            await service.load();
            return service;
        };
    };
    return { shared, device };
}

const OPENAI: File = { modelProvider: "openai", openaiModel: "text-embedding-3-small", openaiApiKey: "sk-openai" };
const OWN_SERVER = { openaiUrl: "http://192.168.0.2:1234/v1", openaiModel: "own", openaiApiKey: "own-key" };

describe("the model is chosen per device", () => {
    beforeEach(() => { setMobile(false); setDatabases([]); });

    it("a model applied on one device does not change another", async () => {
        const { shared, device } = vault({ ...OPENAI, showLinkButton: false });
        const [startA, startB] = [device(), device()];
        const a = await startA();
        await startB();

        await a.update({ modelProvider: "ollama", ollamaUrl: "http://localhost:11434", ollamaModel: "bge-m3" });
        await a.update({ showLinkButton: true });
        const b = await startB();

        expect(b.get()).toMatchObject({ ...OPENAI, showLinkButton: true });
        expect(b.get().ollamaModel).toBeUndefined();
        // Saving another setting there does not undo the choice in the file either.
        await b.update({ showAtBottom: false });
        expect(shared.file).toMatchObject({ modelProvider: "ollama", ollamaModel: "bge-m3", showAtBottom: false });
        expect((await startA()).get().modelProvider).toBe("ollama");
    });

    it("a new device starts with the model applied last", async () => {
        const { device } = vault(OPENAI);
        const a = await device()();
        await a.update({ modelProvider: "gemini", geminiModel: "gemini-embedding-001", geminiApiKey: "g" });
        expect((await device()()).get()).toMatchObject({ modelProvider: "gemini", geminiModel: "gemini-embedding-001", geminiApiKey: "g" });
    });

    it.each([
        ["a phone without an index", true, [], "openai"],
        ["a phone that already runs it", true, ["v-similar-notes-mtimes"], "builtin"],
        ["a phone with another vault's index", true, ["w-similar-notes-mtimes"], "openai"],
        ["a computer", false, [], "builtin"],
    ] as const)("the built-in model from the file on %s", async (_name, mobile, databases, provider) => {
        setMobile(mobile);
        setDatabases([...databases]);
        const { shared, device } = vault({ modelProvider: "builtin", modelId: "m" });
        const start = device();
        const phone = await start();
        expect(phone.get().modelProvider).toBe(provider);
        // It stays so once an index exists, and the file keeps the computer's choice.
        setDatabases(["v-similar-notes-mtimes"]);
        await phone.update({ showLinkButton: true });
        expect((await start()).get().modelProvider).toBe(provider);
        expect(shared.file?.modelProvider).toBe("builtin");
    });

    it("a GPU turned off after it failed here stays off here only", async () => {
        const { shared, device } = vault({ modelProvider: "builtin", modelId: "m", useGPU: true });
        const start = device();
        await (await start()).update({ useGPU: false });
        expect((await start()).get().useGPU).toBe(false);
        expect(shared.file?.useGPU).toBe(true);
        expect((await device()()).get().useGPU).toBe(true);
    });

    it("an API key goes only to the server it was saved for", async () => {
        const { device } = vault(OPENAI);
        const [startA, startB] = [device(), device()];
        const a = await startA();
        await startB();
        await a.update({ modelProvider: "openai", ...OWN_SERVER });
        // B still uses OpenAI, with its own key.
        expect((await startB()).get().openaiApiKey).toBe("sk-openai");
        expect((await startB()).get().openaiUrl).toBeUndefined();
        // A key replaced for the server B uses reaches B.
        await a.update({ modelProvider: "openai", openaiUrl: "https://api.openai.com/v1", openaiApiKey: "sk-new" });
        expect((await startB()).get().openaiApiKey).toBe("sk-new");
    });

    it("a device that has no key does not take away the key of another", async () => {
        const { shared, device } = vault({ modelProvider: "builtin", modelId: "m" });
        const [startA, startB] = [device(), device()];
        await startA();
        await (await startB()).update(OPENAI);
        await (await startA()).update({ modelProvider: "ollama", ollamaModel: "bge-m3" });
        expect(shared.file).toMatchObject({ modelProvider: "ollama", openaiApiKey: "sk-openai" });
        expect((await startB()).get()).toMatchObject(OPENAI);
    });

    it("a file without a key leaves the key saved here, and another provider leaves the file's server and key", async () => {
        const { shared, device } = vault(OPENAI);
        const [startA, startB] = [device(), device()];
        await startA();
        await (await startB()).update({ modelProvider: "openai", ...OWN_SERVER });
        await (await startA()).update({ modelProvider: "gemini", geminiModel: "g" });
        expect(shared.file).toMatchObject({ modelProvider: "gemini", ...OWN_SERVER });

        delete shared.file?.openaiApiKey;
        expect((await startB()).get()).toMatchObject(OWN_SERVER);
    });

    it("a new installation has nothing to take over", async () => {
        setMobile(true);
        const { shared, device } = vault(null);
        const start = device();
        const phone = await start();
        expect(phone.get().modelProvider).toBe("openai");
        await phone.update({ showLinkButton: true });
        expect(shared.file?.modelProvider).toBe("openai");
        expect((await start()).get().modelProvider).toBe("openai");
    });

    it.each([
        ["a phone", true, "openai", { modelProvider: "builtin", modelId: "m" }],
        ["a computer", false, "builtin", OPENAI],
    ] as const)("%s that started before the settings of another device arrived keeps its model", async (_name, mobile, provider, arrived) => {
        setMobile(mobile);
        const { shared, device } = vault(null);
        const start = device();
        expect((await start()).get().modelProvider).toBe(provider);
        setDatabases(["v-similar-notes-mtimes"]);
        shared.file = { ...arrived, showLinkButton: true };
        expect((await start()).get()).toMatchObject({ modelProvider: provider, showLinkButton: true });
    });
});
