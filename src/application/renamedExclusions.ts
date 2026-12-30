import { Notice, type Plugin } from "obsidian";
import { logRejection } from "@/utils/logRejection";
import type { SettingsService } from "./SettingsService";

const NOTICE_MS = 10_000;

/**
 * Keeps a folder or file that a path pattern names excluded when it is renamed
 * or moved in Obsidian, and says so (frontmatter-exclusion spec §2.2).
 * Registered at load: a rename can come before the index is ready.
 */
export function followRenamedExclusions(plugin: Plugin, settingsService: SettingsService): void {
    const follow = async (oldPath: string, newPath: string) => {
        const added = await settingsService.followRename(oldPath, newPath);
        if (added.length === 0) return;
        const names = added.map((pattern) => `"${pattern}"`).join(", ");
        new Notice(`Similar Notes: Added ${names} to Path patterns in Settings, so what you renamed or moved stays excluded.`, NOTICE_MS);
    };
    plugin.registerEvent(
        plugin.app.vault.on("rename", (file, oldPath) => logRejection(follow(oldPath, file.path), "follow a renamed exclusion"))
    );
}
