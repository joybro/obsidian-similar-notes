import type { SettingsService, SimilarNotesSettings } from "@/application/SettingsService";
import { isValidGlobPattern } from "@/utils/folderExclusion";
import type { NoteExclusionSource } from "@/utils/noteExclusion";
import type { Setting } from "obsidian";

/**
 * UI pieces of the "Exclude files from index" settings group (frontmatter-
 * exclusion spec §4): the path-glob textarea, the frontmatter-rule textarea,
 * and the excluded-files preview renderer. Extracted from
 * IndexSettingsSection, which owns the group layout and the exclusion
 * predicate.
 */

export interface FieldLeft {
    /** At once, before a button that was pressed to leave the field acts. */
    settle: () => void;
    /** Adds or removes lines, so it waits until that press is over. */
    redraw: () => void;
}

/**
 * Calls back when the cursor leaves a field. A window that loses focus also
 * blurs its field, but the field stays the active element: whoever looks up a
 * folder name in another window has not finished the rule.
 *
 * Pressing a button blurs the field while the mouse is still down. A line that
 * came or went right then would move the button away from under the mouse, and
 * the press would do nothing.
 */
export function onFieldLeft(inputEl: HTMLElement, { settle, redraw }: FieldLeft): void {
    const doc = inputEl.ownerDocument;
    let pressed = false;
    let waiting = false;
    const onPress = () => { pressed = true; };
    const onRelease = () => {
        pressed = false;
        if (!waiting) return;
        waiting = false;
        stop();
        // After the click, which follows the release.
        window.setTimeout(redraw, 0);
    };
    // A drag or a context menu can end a press without a mouseup.
    const releases = ["mouseup", "dragend", "contextmenu"] as const;
    const stop = () => {
        doc.removeEventListener("mousedown", onPress, true);
        releases.forEach((name) => doc.removeEventListener(name, onRelease, true));
    };
    inputEl.addEventListener("focus", () => {
        doc.addEventListener("mousedown", onPress, true);
        releases.forEach((name) => doc.addEventListener(name, onRelease, true));
    });
    inputEl.addEventListener("blur", () => {
        if (doc.activeElement === inputEl) return;
        settle();
        if (pressed) {
            waiting = true;
            return;
        }
        stop();
        redraw();
    });
}

export function buildExcludePathsSetting(
    setting: Setting,
    settings: SimilarNotesSettings,
    settingsService: SettingsService,
    onChanged: () => void,
    onLeft: FieldLeft
): void {
    setting
        .setName("Path patterns")
        .setDesc("Enter glob patterns to exclude folders/files from indexing (one per line). Excluded notes (by path or frontmatter) never appear in other notes' results, starting right away. Press Apply rules below to remove newly excluded notes from the index and to index notes you no longer exclude. With a cloud API (OpenAI, Gemini), an excluded note's text is never sent: link suggestions don't open in it (unless you turn on \"Link suggestions in excluded notes\" under Display) and, after you apply the rules, its own Similar notes panel shows no similar notes. With a local model both still work.")
        .addTextArea((text) => {
            text.inputEl.rows = 5;
            text.inputEl.cols = 40;
            text.setValue(settings.excludeFolderPatterns.join("\n"));
            onFieldLeft(text.inputEl, onLeft);
            text.setPlaceholder("Templates/\nArchive/\n**/*.excalidraw.md\n**/drafts/*");

            const errorClass = "similar-notes-regexp-error";
            const linesOf = (value: string) => value.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);

            // A pattern was added because its folder was renamed: with the old
            // text in the field, the next key would take it out again. The news
            // of a key comes after its save, when more may be typed: so compare
            // with the settings as they are now, which follow every key at once.
            const changes = settingsService.getNewSettingsObservable().subscribe((changed) => {
                if (!text.inputEl.isConnected) return changes.unsubscribe();
                if (!changed.excludeFolderPatterns) return;
                const now = settingsService.get().excludeFolderPatterns.join("\n");
                if (linesOf(text.inputEl.value).filter(isValidGlobPattern).join("\n") === now) return;
                text.setValue(now);
                onChanged();
            });

            text.onChange(async (value) => {
                let hasError = false;
                text.inputEl.removeClass(errorClass);

                const patterns = linesOf(value);
                const validPatterns: string[] = [];

                for (const pattern of patterns) {
                    if (isValidGlobPattern(pattern)) {
                        validPatterns.push(pattern);
                    } else {
                        hasError = true;
                    }
                }

                if (hasError) {
                    text.inputEl.addClass(errorClass);
                }

                await settingsService.update({ excludeFolderPatterns: validPatterns });
                onChanged();
            });
        });
}

export function buildExcludeFrontmatterSetting(
    setting: Setting,
    settings: SimilarNotesSettings,
    settingsService: SettingsService,
    onChanged: () => void,
    onLeft: FieldLeft
): void {
    setting
        .setName("Frontmatter properties")
        .setDesc(
            "Exclude notes whose frontmatter matches a rule (one per line)."
        )
        .addTextArea((text) => {
            text.inputEl.rows = 4;
            text.inputEl.cols = 40;
            text.setValue((settings.excludeFrontmatterRules || []).join("\n"));
            onFieldLeft(text.inputEl, onLeft);
            text.setPlaceholder("noindex\ntags: noindex\nembed: false");

            text.onChange(async (value) => {
                const rules = value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) => line.length > 0);
                await settingsService.update({
                    excludeFrontmatterRules: rules,
                });
                onChanged();
            });
        });

    // Rule syntax reference, below the one-line description.
    const syntax = setting.descEl.createEl("ul");
    syntax.createEl("li").setText("key — property exists and is not false or empty");
    syntax.createEl("li").setText(
        "key: value — property equals the value, or the list contains it"
    );
}

export interface ExcludedFileEntry {
    path: string;
    source: NoteExclusionSource;
}

/**
 * Render the excluded-files preview: one row per file, badged with the
 * mechanism that excluded it (frontmatter-exclusion spec §3).
 */
export function renderExcludedFilesList(
    descEl: HTMLElement,
    listEl: HTMLElement,
    entries: ExcludedFileEntry[]
): void {
    descEl.empty();
    descEl.createDiv({ text: "Excluded files:" });
    descEl.createDiv({
        cls: "similar-notes-excluded-total",
        text: `${entries.length} files total`,
    });

    listEl.empty();

    if (entries.length === 0) {
        const emptyMessage = listEl.createDiv("similar-notes-excluded-empty");
        emptyMessage.setText("No files excluded");
        return;
    }

    entries.slice(0, 100).forEach((entry) => {
        const fileItem = listEl.createDiv("similar-notes-excluded-file-item");
        fileItem.title = entry.path;
        fileItem
            .createSpan("similar-notes-excluded-file-path")
            .setText(entry.path);
        fileItem
            .createSpan(
                `similar-notes-exclusion-badge similar-notes-exclusion-badge-${entry.source}`
            )
            .setText(entry.source);
    });
}
