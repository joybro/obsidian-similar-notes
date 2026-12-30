import type { App } from "obsidian";
import { DEFAULT_PATH_PATTERNS } from "@/application/SettingsService";
import type { NoteExclusionSettings } from "@/utils/noteExclusion";
import { unmatchedFrontmatterRules, unmatchedPathPatterns } from "@/utils/unmatchedRules";

const TAG_RULE = /^(#|tags?\s*:)/i;
const quoted = (rules: string[]) => rules.map((rule) => `"${rule}"`).join(", ");

/**
 * The line under "Path patterns" and "Frontmatter properties" that names the
 * rules no note matches (frontmatter-exclusion spec §4): such a rule keeps
 * nothing out, and nothing else says so.
 */
export class UnmatchedRuleHints {
    private rows: { descEl: HTMLElement; text: () => string; line?: HTMLElement }[] = [];

    constructor(private readonly app: App, private readonly rules: () => NoteExclusionSettings) {}

    /** The rows are about to be drawn anew. */
    reset(): void {
        this.rows = [];
    }

    attachPaths(descEl: HTMLElement): void {
        this.rows.push({ descEl, text: () => this.pathText() });
    }

    attachFrontmatter(descEl: HTMLElement): void {
        this.rows.push({ descEl, text: () => this.frontmatterText() });
    }

    /** Not at every key: half a name matches nothing, and on a phone the line would push the field down. */
    update(): void {
        for (const row of this.rows) {
            const text = row.text();
            if (!text) {
                row.line?.remove();
                row.line = undefined;
                continue;
            }
            row.line ??= row.descEl.createDiv("similar-notes-rule-hint");
            row.line.setText(text);
        }
    }

    private pathText(): string {
        const patterns = this.rules().excludeFolderPatterns;
        if (patterns.length === 0) return "";
        const paths = this.app.vault.getAllLoadedFiles().map((file) => file.path);
        const unmatched = unmatchedPathPatterns(patterns, paths, DEFAULT_PATH_PATTERNS);
        if (unmatched.length === 0) return "";
        return `Nothing in this vault matches ${quoted(unmatched)}. Remove the line, or correct it if the folder has another name now.`;
    }

    private frontmatterText(): string {
        const rules = this.rules().excludeFrontmatterRules;
        if (rules.length === 0) return "";
        const caches = this.app.vault.getMarkdownFiles().map((file) => this.app.metadataCache.getFileCache(file));
        // Obsidian is still reading notes: what is not read yet may match.
        if (caches.some((cache) => !cache)) return "";
        const unmatched = unmatchedFrontmatterRules(rules, caches.map((cache): Record<string, unknown> => cache?.frontmatter ?? {}));
        if (unmatched.length === 0) return "";
        const tags = unmatched.some((rule) => TAG_RULE.test(rule)) ? " A tag in the text of a note does not count, only its tags property." : "";
        return `No note matches ${quoted(unmatched)}.${tags}`;
    }
}
