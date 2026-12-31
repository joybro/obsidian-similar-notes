import type { Setting } from "obsidian";
import type { SettingsService } from "@/application/SettingsService";
import { isCloudProvider } from "@/utils/cloudProvider";
import { logRejection } from "@/utils/logRejection";
import type { SettingRow } from "./settingDefinitions";

export const EXCLUDED_NOTES_ROW_NAME = "Link suggestions in excluded notes";

/**
 * The link suggestion rows of the Display group: the trigger, and whether it
 * also opens in excluded notes (frontmatter-exclusion spec §2.1). The second
 * row does nothing with a local model, where suggestions open everywhere, so
 * it is shown with a cloud provider only.
 */
export function linkSuggestionSettingRows(settingsService: SettingsService): SettingRow[] {
    const settings = settingsService.get();
    const rows: SettingRow[] = [
        { name: "Semantic link trigger", render: (setting: Setting) => {
            setting
                .setName("Semantic link trigger")
                .setDesc(
                    "Type this prefix in the editor to get semantic note suggestions and insert a [[link]]. Leave empty to disable. Cannot start with '['."
                )
                .addText((text) => {
                    text
                        .setValue(settings.semanticLinkTrigger)
                        .setPlaceholder(";;")
                        .onChange(async (value) => {
                            const trigger = value.trim();
                            // Reject '[' prefixes so the trigger can never
                            // re-collide with Obsidian's built-in [[ suggester.
                            if (trigger.startsWith("[")) return;
                            await settingsService.update({
                                semanticLinkTrigger: trigger,
                            });
                        });
                    text.inputEl.addClass("similar-notes-input-w80");
                });
        } },
    ];
    if (!isCloudProvider(settings.modelProvider)) return rows;
    rows.push({ name: EXCLUDED_NOTES_ROW_NAME, render: (setting: Setting) => {
        setting
            .setName(EXCLUDED_NOTES_ROW_NAME)
            .setDesc(
                "Open link suggestions in excluded notes too. What you type after the trigger there is then sent to OpenAI or Gemini."
            )
            .addToggle((toggle) => {
                toggle.setValue(settings.linkSuggestionsInExcludedNotes ?? false).onChange((value) => {
                    logRejection(
                        settingsService.update({ linkSuggestionsInExcludedNotes: value }),
                        "save setting"
                    );
                });
            });
    } });
    return rows;
}
