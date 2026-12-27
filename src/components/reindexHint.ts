import type { SimilarNotesSettings } from "@/application/SettingsService";

type TextSettings = Pick<SimilarNotesSettings, "includeFrontmatter" | "excludeRegexPatterns">;
export type ReindexSetting = keyof TextSettings;

const HINT = "Applies to notes you edit from now on. Use Reindex to apply it to all notes.";

/**
 * The line under a setting that already indexed notes do not follow until a
 * reindex (indexing-status spec §4.6). It is there only while the setting
 * differs from the one the index was built with, as far as this session knows.
 */
export class ReindexHints {
    /** The settings, as text, since the index was last empty or this was created. */
    private indexed: Record<ReindexSetting, string>;
    private rows = new Map<ReindexSetting, { descEl: HTMLElement; onReindex?: () => void; line?: HTMLElement }>();

    constructor(
        private readonly settings: () => TextSettings,
        private readonly isIndexEmpty: () => boolean
    ) {
        this.indexed = this.current();
    }

    private current(): Record<ReindexSetting, string> {
        const { includeFrontmatter, excludeRegexPatterns } = this.settings();
        return {
            includeFrontmatter: String(includeFrontmatter),
            excludeRegexPatterns: JSON.stringify(excludeRegexPatterns ?? []),
        };
    }

    /** Every note is indexed with the current settings from here on. */
    indexCleared(): void {
        this.indexed = this.current();
        this.rows.forEach((_, name) => this.update(name));
    }

    /** onReindex adds a button, for a row that is far from "Reindex notes". */
    attach(name: ReindexSetting, descEl: HTMLElement, onReindex?: () => void): void {
        this.rows.set(name, { descEl, onReindex });
        this.update(name);
    }

    update(name: ReindexSetting): void {
        const row = this.rows.get(name);
        if (!row) return;
        const needed = !this.isIndexEmpty() && this.current()[name] !== this.indexed[name];
        if (needed === (row.line !== undefined)) return;
        if (!needed) {
            row.line?.remove();
            row.line = undefined;
            return;
        }
        const doc = row.descEl.ownerDocument;
        row.line = doc.createElement("div");
        row.line.className = "similar-notes-reindex-hint";
        row.line.textContent = HINT;
        if (row.onReindex) {
            const button = doc.createElement("button");
            button.type = "button";
            button.textContent = "Reindex";
            button.addEventListener("click", row.onReindex);
            row.line.appendChild(button);
        }
        row.descEl.appendChild(row.line);
    }
}
