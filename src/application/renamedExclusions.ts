import { Notice, type Plugin, type TAbstractFile } from "obsidian";
import { shouldExcludeFile } from "@/utils/folderExclusion";
import { logRejection } from "@/utils/logRejection";
import type { SettingsService } from "./SettingsService";

const NOTICE_MS = 10_000;

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** The notes in a folder that was just renamed, from the folder on: `Sub/a.md`. */
function notesIn(plugin: Plugin, oldPath: string, newPath: string): string[] {
    return plugin.app.vault.getMarkdownFiles().flatMap(({ path }) => {
        const folder = [newPath, oldPath].find((candidate) => path.startsWith(`${candidate}/`));
        return folder === undefined ? [] : [path.slice(folder.length + 1)];
    });
}

/**
 * Keeps a folder or file that a path pattern names excluded when it is renamed
 * or moved in Obsidian, and says so (frontmatter-exclusion spec §2.2).
 * A pattern that matched the old name by a wildcard is not followed: with one
 * for names that begin with `_`, taking the `_` away may be how the user
 * includes a folder again. That is only said. A folder moved out of an excluded one is included on purpose.
 * Registered at load: a rename can come before the index is ready.
 */
export function followRenamedExclusions(plugin: Plugin, settingsService: SettingsService): void {
    const follow = async (file: TAbstractFile, oldPath: string) => {
        const newPath = file.path;
        // Looked up before the first await: the notes are at one of the two paths now.
        // Not for a note: each note in a renamed folder comes here too, and has none in it.
        const notes = "children" in file ? notesIn(plugin, oldPath, newPath) : [];
        const added = await settingsService.followRename(oldPath, newPath);
        if (added.length === 0) {
            const patterns = settingsService.get().excludeFolderPatterns;
            const freed = parentOf(oldPath) === parentOf(newPath) && notes.some((note) =>
                shouldExcludeFile(`${oldPath}/${note}`, patterns) && !shouldExcludeFile(`${newPath}/${note}`, patterns));
            if (freed) {
                new Notice(`Similar Notes: Your path patterns excluded notes in "${oldPath}", but not in "${newPath}". To keep them excluded, add "${newPath}/" to Path patterns in Settings.`, NOTICE_MS);
            }
            return;
        }
        const names = added.map((pattern) => `"${pattern}"`).join(", ");
        new Notice(`Similar Notes: Added ${names} to Path patterns in Settings, so what you renamed or moved stays excluded.`, NOTICE_MS);
    };
    plugin.registerEvent(
        plugin.app.vault.on("rename", (file, oldPath) => logRejection(follow(file, oldPath), "follow a renamed exclusion"))
    );
}
