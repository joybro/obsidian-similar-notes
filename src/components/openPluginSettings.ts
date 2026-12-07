import type { App } from "obsidian";

/**
 * Open Obsidian's settings on this plugin's tab. Shared by the status bar
 * menu's Settings item and the panel's Open settings button, so both lead
 * to the same place.
 */
export function openPluginSettings(app: App): void {
    app.setting.open();
    app.setting.openTabById("similar-notes");
}
