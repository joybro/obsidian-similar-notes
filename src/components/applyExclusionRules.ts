import log from "loglevel";
import { Notice, type App } from "obsidian";
import type MainPlugin from "../main";
import { LoadModelModal } from "./LoadModelModal";

/** Asks before syncing the index with the current exclusion rules, then says what was queued. */
export function confirmApplyExclusionRules(app: App, plugin: MainPlugin, onApplied: () => void): void {
    const preview = plugin.previewExclusionApplication();

    if (preview.removed === 0 && preview.added === 0) {
        new Notice("No changes needed - index is already synchronized with current patterns");
        return;
    }

    let message = "Apply exclusion patterns?\n\n";
    if (preview.removed > 0 && preview.added > 0) {
        message += `This will remove ${preview.removed} files and add ${preview.added} files to the similarity index.`;
    } else if (preview.removed > 0) {
        message += `This will remove ${preview.removed} files from the similarity index.`;
    } else {
        message += `This will add ${preview.added} files to the similarity index.`;
    }
    message += "\n\nDo you want to continue?";

    new LoadModelModal(
        app,
        message,
        async () => {
            try {
                new Notice("Applying exclusion patterns...");
                const result = await plugin.applyExclusionPatterns();

                let successMessage = "Exclusion patterns applied";
                if (result.removed > 0 && result.added > 0) {
                    successMessage += ` - ${result.removed} files queued for removal, ${result.added} files queued for indexing`;
                } else if (result.removed > 0) {
                    successMessage += ` - ${result.removed} files queued for removal`;
                } else if (result.added > 0) {
                    successMessage += ` - ${result.added} files queued for indexing`;
                }

                new Notice(successMessage);
                onApplied();
            } catch (error) {
                log.error("Failed to apply exclusion patterns:", error);
                new Notice(
                    `Failed to apply exclusion patterns: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        },
        () => {
            // User cancelled
        }
    ).open();
}
