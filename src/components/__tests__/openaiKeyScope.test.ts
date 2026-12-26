import { deviceStorage } from "@/__mocks__/deviceStorage";
import { mockApiState } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "@/adapter/openai";
import { SettingsService, type SimilarNotesSettings } from "@/application/SettingsService";
import type { EmbeddingService } from "@/domain/service/EmbeddingService";
import type MainPlugin from "../../main";
import { SimilarNotesSettingTab } from "../SimilarNotesSettingTab";

vi.mock("../LoadModelModal", () => ({
    // The user presses Continue at once.
    LoadModelModal: class {
        constructor(_app: unknown, _message: string, private onContinue: () => Promise<void>) {}
        open() {
            void this.onContinue();
        }
    },
}));

const OPENAI = "https://api.openai.com/v1";
const LOCAL = "http://192.168.0.9:1234/v1";

const heldFor = (server: string) =>
    `Your saved key is for ${server}, so it is not sent to this server. Apply Changes removes it. Enter a key if this server needs one.`;

type Row = { id?: string; name?: string; render: (setting: unknown) => void };

type Drawn = ReturnType<Awaited<ReturnType<typeof openTab>>["draw"]>;

/** The settings tab with the rows of one drawing kept on screen. */
async function openTab(saved: Partial<SimilarNotesSettings> = {}) {
    const settingsService = new SettingsService({
        app: deviceStorage(),
        loadData: async () => ({
            modelProvider: "openai",
            openaiUrl: OPENAI,
            openaiApiKey: "sk-saved",
            openaiModel: "text-embedding-3-small",
            ...saved,
        }),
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

    const draw = () => {
        const rows = tab.getSettingDefinitions().flatMap((g) => ("items" in g ? g.items : [])) as unknown as Row[];
        const render = (match: (r: Row) => boolean) => {
            const shown = { value: "", desc: "", type: (_: string) => {}, press: async () => {} };
            const text = {
                inputEl: document.createElement("input"),
                setPlaceholder: () => text,
                setValue: (v: string) => ((shown.value = v), text),
                onChange: (cb: (v: string) => void) => ((shown.type = (v) => ((shown.value = v), cb(v))), text),
            };
            const button = {
                setButtonText: () => button,
                setDisabled: () => button,
                setCta: () => button,
                removeCta: () => button,
                onClick: (cb: () => Promise<void>) => ((shown.press = cb), button),
            };
            const setting = {
                setName: () => setting,
                setDesc: (d: string) => ((shown.desc = d), setting),
                addText: (cb: (t: typeof text) => void) => (cb(text), setting),
                addButton: (cb: (b: typeof button) => void) => (cb(button), setting),
            };
            rows.find(match)?.render(setting);
            return shown;
        };
        return {
            url: render((r) => r.id === "openai:Server URL"),
            key: render((r) => r.id === "openai:API key"),
            test: render((r) => r.id === "openai:Test connection"),
            apply: render((r) => r.name === "Apply model changes"),
        };
    };
    return { tab, settingsService, draw };
}

describe("the saved OpenAI key stays with its server", () => {
    const sent: [string, string | undefined][] = [];

    beforeEach(() => {
        mockApiState.version = "1.13.0";
        sent.length = 0;
        vi.spyOn(OpenAIClient.prototype, "embedText").mockImplementation(async function (this: OpenAIClient) {
            sent.push([this.getBaseUrl(), (this as unknown as { apiKey?: string }).apiKey]);
            return {} as never;
        });
    });
    afterEach(() => {
        mockApiState.version = "1.12.0";
        vi.restoreAllMocks();
    });

    it("Test sends no key to another server, and the field shows that", async () => {
        const rows = (await openTab()).draw();
        expect(rows.key.value).toBe("sk-saved");
        rows.url.type(LOCAL);
        expect(rows.key.value).toBe("");
        expect(rows.key.desc).toBe(heldFor("api.openai.com"));
        await rows.test.press();
        expect(sent).toEqual([[LOCAL, undefined]]);
    });

    it("Apply saves the new server without the key", async () => {
        const { settingsService, draw } = await openTab();
        const rows = draw();
        rows.url.type(LOCAL);
        await rows.apply.press();
        await vi.waitFor(() => expect(settingsService.get().openaiUrl).toBe(LOCAL));
        expect(settingsService.get().openaiApiKey).toBe("");
    });

    it.each([
        ["after the URL", (r: Drawn) => (r.url.type(LOCAL), r.key.type("sk-new"))],
        ["before the URL", (r: Drawn) => (r.key.type("sk-new"), r.url.type(LOCAL))],
        ["the same key on purpose", (r: Drawn) => (r.url.type(LOCAL), r.key.type("sk-saved"))],
    ])("a key typed %s is used", async (_name, type) => {
        const rows = (await openTab()).draw();
        type(rows);
        const typed = rows.key.value;
        expect(typed).toMatch(/^sk-/);
        await rows.test.press();
        expect(sent).toEqual([[LOCAL, typed]]);
    });

    it("a letter typed and taken back does not free the saved key", async () => {
        const rows = (await openTab()).draw();
        rows.key.type("sk-savedx");
        rows.key.type("sk-saved");
        rows.url.type(LOCAL);
        expect(rows.key.value).toBe("");
        expect(rows.key.desc).toBe(heldFor("api.openai.com"));
        await rows.test.press();
        expect(sent).toEqual([[LOCAL, undefined]]);
    });

    it("a letter typed and taken back at the other server leaves the saved key for its own", async () => {
        const rows = (await openTab()).draw();
        rows.url.type(LOCAL);
        rows.key.type("x");
        expect(rows.key.desc).toContain("Your OpenAI API key");
        rows.key.type("");
        expect(rows.key.desc).toBe(heldFor("api.openai.com"));
        await rows.test.press();
        rows.url.type(OPENAI);
        expect(rows.key.value).toBe("sk-saved");
        await rows.test.press();
        expect(sent).toEqual([[LOCAL, undefined], [OPENAI, "sk-saved"]]);
    });

    it("a cleared key stays cleared at every address", async () => {
        const rows = (await openTab()).draw();
        rows.key.type("");
        rows.url.type(LOCAL);
        rows.url.type(OPENAI);
        expect(rows.key.value).toBe("");
        await rows.test.press();
        expect(sent).toEqual([[OPENAI, undefined]]);
    });

    it("a key typed for the new server stays while its address is still being typed", async () => {
        const rows = (await openTab()).draw();
        rows.url.type("http://192.168.0.9");
        rows.key.type("sk-new");
        expect(rows.key.desc).toContain("Your OpenAI API key");
        rows.url.type(LOCAL);
        expect(rows.key.value).toBe("sk-new");
        await rows.test.press();
        expect(sent).toEqual([[LOCAL, "sk-new"]]);
    });

    it("typing the saved address again brings the key back", async () => {
        const rows = (await openTab()).draw();
        for (const url of ["https://api.openai.com", "https://api.opena", "", "https:/", "https://api.openai.com/v1"]) rows.url.type(url);
        expect(rows.key.value).toBe("sk-saved");
        expect(rows.key.desc).toContain("Your OpenAI API key");
        await rows.test.press();
        expect(sent).toEqual([[OPENAI, "sk-saved"]]);
    });

    it.each([
        ["http://localhost:1234/v1", "http://localhost:1234/v2", "sk-saved"],
        ["http://localhost:1234/v1", "http://localhost:4321/v1", undefined],
        ["https://host/v1", "http://host/v1", undefined],
        ["https://host/v1", "", undefined],
        ["", OPENAI, "sk-saved"],
        [OPENAI, "not an address", undefined],
        ["localhost:1234/v1", "otherhost:1234/v1", undefined],
        ["192.168.0.9/v1", "192.168.0.8/v1", undefined],
        ["localhost:1234/v1", "localhost:1234/v1", "sk-saved"],
    ])("saved for %s, tested at %s", async (openaiUrl, url, key) => {
        const rows = (await openTab({ openaiUrl })).draw();
        rows.url.type(url);
        await rows.test.press();
        expect(sent.map(([, k]) => k)).toEqual([key]);
    });

    it("a redraw keeps the empty field, and leaving the tab brings the saved values back", async () => {
        const { tab, draw } = await openTab();
        draw().url.type(LOCAL);
        const again = draw();
        expect([again.url.value, again.key.value]).toEqual([LOCAL, ""]);
        expect(again.key.desc).toBe(heldFor("api.openai.com"));
        again.key.type("sk-new");
        tab.hide();
        const reopened = draw();
        expect([reopened.url.value, reopened.key.value]).toEqual([OPENAI, "sk-saved"]);
        reopened.url.type(LOCAL);
        expect(reopened.key.value).toBe("");
    });

    it.each([
        ["", LOCAL, "api.openai.com"],
        ["http://192.168.0.9:1234/v1", OPENAI, "192.168.0.9:1234"],
        ["https://me:secret@host.example:8443/v1?key=abc#frag", OPENAI, "host.example:8443"],
        ["localhost:1234/v1", OPENAI, "another server"],
        ["not an address", OPENAI, "another server"],
        [OPENAI, "not an address", "api.openai.com"],
        ["https://host.example/v1", "http://host.example/v1", "https://host.example"],
    ])("saved for %s, set to %s: the field names %s", async (openaiUrl, url, server) => {
        const { draw } = await openTab({ openaiUrl });
        const rows = draw();
        rows.url.type(url);
        expect(rows.key.desc).toBe(heldFor(server));
        expect(draw().key.desc).toBe(heldFor(server));
    });

    it("the named server follows the address while it is typed", async () => {
        const rows = (await openTab()).draw();
        rows.url.type("http://api.openai.com");
        expect(rows.key.desc).toBe(heldFor("https://api.openai.com"));
        rows.url.type("http://api.openai.com:1234");
        expect(rows.key.desc).toBe(heldFor("api.openai.com"));
        rows.key.type("sk-new");
        rows.url.type(LOCAL);
        expect(rows.key.desc).toContain("Your OpenAI API key");
    });

    it("says nothing about a saved key when there is none", async () => {
        const rows = (await openTab({ openaiApiKey: "" })).draw();
        rows.url.type(LOCAL);
        expect(rows.key.desc).toContain("Your OpenAI API key");
    });
});
