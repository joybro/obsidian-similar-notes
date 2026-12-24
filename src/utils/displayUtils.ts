import type { TFile } from "obsidian";

/**
 * Get the display text for a note based on the current settings.
 * `title` is what the row shows when it does not show the path; `shownTitles`
 * holds that text for every row of the list, this one included
 * (title-property spec §3).
 */
export function getNoteDisplayText(
    file: TFile,
    title: string,
    options: { noteDisplayMode: "title" | "path" | "smart" },
    shownTitles: string[]
): string {
    switch (options.noteDisplayMode) {
        case "path":
            return file.path;
        case "smart":
            // Show the path only when another row would read the same. The same
            // text can be stored in two Unicode forms (NFC, NFD).
            if (shownTitles.filter((shown) => shown.normalize() === title.normalize()).length > 1) {
                return file.path.replace(/\.md$/, "");
            }
            return title;
        case "title":
        default:
            return title;
    }
}

/**
 * Abbreviate a file path if it's too long
 * For now, just return the path as-is, CSS will handle truncation
 * TODO: Implement dynamic path abbreviation based on available width
 */
export function abbreviatePath(path: string, maxLength?: number): string {
    if (!maxLength) {
        return path;
    }

    if (path.length <= maxLength) {
        return path;
    }

    // Simple abbreviation: show start and end
    const startLength = Math.floor(maxLength * 0.3);
    const endLength = Math.floor(maxLength * 0.6);

    if (startLength + endLength + 3 >= maxLength) {
        return path;
    }

    return `${path.slice(0, startLength)}...${path.slice(-endLength)}`;
}
