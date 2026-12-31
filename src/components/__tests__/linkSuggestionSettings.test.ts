import { describe, expect, it } from "vitest";
import type { SettingsService } from "@/application/SettingsService";
import { EXCLUDED_NOTES_ROW_NAME, linkSuggestionSettingRows } from "../linkSuggestionSettings";

const rowNames = (modelProvider: string) =>
    linkSuggestionSettingRows({
        get: () => ({ modelProvider, semanticLinkTrigger: ";;" }),
    } as unknown as SettingsService).map((row) => row.name);

describe("link suggestion settings rows (frontmatter-exclusion spec §2.1)", () => {
    it.each(["openai", "gemini"])("offers suggestions in excluded notes with %s", (provider) => {
        expect(rowNames(provider)).toEqual(["Semantic link trigger", EXCLUDED_NOTES_ROW_NAME]);
    });

    // Suggestions open everywhere with a local model: the switch would do nothing.
    it.each(["builtin", "ollama"])("has no such row with %s", (provider) => {
        expect(rowNames(provider)).toEqual(["Semantic link trigger"]);
    });
});
