import type { Setting } from "obsidian";
import type { SettingsService } from "@/application/SettingsService";
import { logRejection } from "@/utils/logRejection";
import type { SettingRow } from "./settingDefinitions";

/** How result rows name a note: display mode and title property (Display group). */
export function noteTitleSettingRows(settingsService: SettingsService): SettingRow[] {
    const settings = settingsService.get();
    return [
        { name: "Note display mode", render: (setting: Setting) => {
            setting
                .setName("Note display mode")
                .setDesc("Choose how note names are displayed in the results")
                .addDropdown((dropdown) => {
                    dropdown
                        .addOption("title", "Title only")
                        .addOption("path", "Full path")
                        .addOption("smart", "Smart (path when duplicates exist)")
                        .setValue(settings.noteDisplayMode)
                        .onChange(async (value: "title" | "path" | "smart") => {
                            await settingsService.update({
                                noteDisplayMode: value,
                            });
                        });
                });
        } },
        // Title property (title-property spec §2)
        { name: "Title property", render: (setting: Setting) => {
            setting
                .setName("Title property")
                .setDesc(
                    "Show this note property (for example title or aliases) in results instead of the file name. Leave empty to show file names."
                )
                .addText((text) => {
                    text
                        .setValue(settings.titleProperty ?? "")
                        .setPlaceholder("title")
                        .onChange((value) => {
                            logRejection(
                                settingsService.update({ titleProperty: value.trim() }),
                                "save setting"
                            );
                        });
                });
        } },
    ];
}
