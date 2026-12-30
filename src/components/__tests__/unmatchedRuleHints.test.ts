import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mockApiState } from "obsidian";
import { BehaviorSubject } from "rxjs";
import type { SettingsService } from "@/application/SettingsService";
import type MainPlugin from "../../main";
import { SimilarNotesSettingTab } from "../SimilarNotesSettingTab";

const PATHS = "Path patterns", PROPERTIES = "Frontmatter properties";

function openTab(rules: { excludeFolderPatterns?: string[]; excludeFrontmatterRules?: string[] }, notes: Record<string, object | null>) {
    const settings: Record<string, unknown> = {
        modelProvider: "ollama", ollamaUrl: "http://localhost:11434", ollamaModel: "nomic-embed-text",
        includeFrontmatter: false, excludeFolderPatterns: [], excludeRegexPatterns: [], excludeFrontmatterRules: [],
        regexpTestInputText: "", minSimilarityThreshold: 0, indexingDelaySeconds: 1, noteDisplayMode: "smart", semanticLinkTrigger: ";;",
        ...rules,
    };
    const settingsService = {
        get: () => settings,
        update: vi.fn(async (patch: object) => void Object.assign(settings, patch)),
        getNewSettingsObservable: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
    } as unknown as SettingsService;
    const files = () => Object.keys(notes).map((path) => ({ path }));
    const plugin = {
        app: {
            vault: { getMarkdownFiles: files, getAllLoadedFiles: files, getFileByPath: (path: string) => ({ path }) },
            metadataCache: { getFileCache: ({ path }: { path: string }) => notes[path] },
        },
        manifest: { version: "0.0.0-test" },
        settleTypedRules: vi.fn(),
    };
    const tab = new SimilarNotesSettingTab(plugin as unknown as MainPlugin, settingsService);
    tab.setMTimeStore({ getIndexedNoteCount$: () => new BehaviorSubject(1), getCurrentIndexedNoteCount: () => 1, getAllPaths: () => [] } as never);
    document.body.appendChild(tab.containerEl);
    tab.display();
    const row = (name: string) => Array.from(tab.containerEl.querySelectorAll<HTMLElement>(".setting-item"))
        .find((el) => el.querySelector(".setting-item-name")?.textContent === name)!;
    return {
        tab,
        hints: (name: string) => Array.from(row(name).querySelectorAll(".similar-notes-rule-hint")).map((el) => el.textContent),
        type: async (name: string, value: string) => {
            const field = row(name).querySelector("textarea")!;
            field.focus();
            field.value = value;
            field.dispatchEvent(new Event("input", { bubbles: true }));
            await vi.advanceTimersByTimeAsync(0);
        },
        leave: (name: string) => row(name).querySelector("textarea")!.blur(),
    };
}

beforeEach(() => { vi.useFakeTimers(); mockApiState.version = "1.12.0"; });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

const NOTES = { "Private/a.md": {}, "b.md": { frontmatter: { tags: ["work"] } } };

it("names the rules that match nothing when the settings open", async () => {
    const t = openTab({ excludeFolderPatterns: ["Gone/", "Private/", "Templates/"], excludeFrontmatterRules: ["noindex", "#work"] }, NOTES);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.hints(PATHS)).toEqual(['Nothing in this vault matches "Gone/". Remove the line, or correct it if the folder has another name now.']);
    expect(t.hints(PROPERTIES)).toEqual(['No note matches "noindex".']);
});

it("says nothing when every rule matches", async () => {
    const t = openTab({ excludeFolderPatterns: ["Private/"], excludeFrontmatterRules: ["tags: work"] }, NOTES);
    await vi.advanceTimersByTimeAsync(0);
    expect([...t.hints(PATHS), ...t.hints(PROPERTIES)]).toEqual([]);
});

it("waits until the field is left, and goes once the rule matches", async () => {
    const t = openTab({}, NOTES);
    await vi.advanceTimersByTimeAsync(0);
    await t.type(PATHS, "Priv");
    expect(t.hints(PATHS)).toEqual([]);
    t.leave(PATHS);
    expect(t.hints(PATHS)).toHaveLength(1);
    await t.type(PATHS, "Priva");
    t.leave(PATHS);
    expect(t.hints(PATHS)).toHaveLength(1);
    expect(t.hints(PATHS)[0]).toContain('"Priva"');
    await t.type(PATHS, "Private/");
    t.leave(PATHS);
    expect(t.hints(PATHS)).toEqual([]);
});

it("a tag rule: says that only the tags property counts", async () => {
    const t = openTab({ excludeFrontmatterRules: ["#private"] }, NOTES);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.hints(PROPERTIES)).toEqual(['No note matches "#private". A tag in the text of a note does not count, only its tags property.']);
});

it("properties: says nothing while Obsidian is still reading notes", async () => {
    const t = openTab({ excludeFrontmatterRules: ["noindex"] }, { ...NOTES, "c.md": null });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.hints(PROPERTIES)).toEqual([]);
});

it("a tab drawn again has the line once", async () => {
    const t = openTab({ excludeFolderPatterns: ["Gone/"] }, NOTES);
    await vi.advanceTimersByTimeAsync(0);
    t.tab.display();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.hints(PATHS)).toHaveLength(1);
});
