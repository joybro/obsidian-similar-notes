import type { SettingsService } from "@/application/SettingsService";
import { applyExclusionPatterns } from "@/utils/indexableText";
import type { Setting } from "obsidian";
import { logRejection } from "@/utils/logRejection";

// A frontmatter block as Obsidian reads it: "---" alone on the very first
// line, at least one line of content, and a closing "---" line.
const FRONTMATTER = /^---\r?\n[\s\S]+?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * What indexing would keep of `text`: the frontmatter goes first unless the
 * user includes it in the index, then the exclusion patterns are applied
 * (an invalid pattern is skipped and reported, the rest still apply).
 */
export function previewIndexedText(
    text: string,
    settings: { includeFrontmatter: boolean; excludeRegexPatterns: string[] }
): { text: string; errors: string[] } {
    const body = settings.includeFrontmatter ? text : text.replace(FRONTMATTER, "");
    const errors: string[] = [];
    const filtered = applyExclusionPatterns(
        body,
        settings.excludeRegexPatterns || [],
        (pattern, e) =>
            errors.push(
                `Skipped invalid RegExp "${pattern}": ${(e as Error).message}`
            )
    );
    return { text: filtered, errors };
}

/**
 * Self-contained "test your exclude RegExp against sample text" widget for the
 * Index settings. Extracted from IndexSettingsSection to keep that file focused
 * (and within the line cap). It owns its textarea refs: render() builds the UI,
 * run() re-applies the current excludeRegexPatterns to the input, and reset()
 * drops the refs when the settings section is torn down.
 */
export class RegexpExclusionTester {
    private inputTextArea?: HTMLTextAreaElement;
    private outputTextArea?: HTMLTextAreaElement;

    constructor(private settingsService: SettingsService) {}

    render(setting: Setting): void {
        const settings = this.settingsService.get();

        setting.settingEl.addClass("similar-notes-regexp-tester");
        setting.setDesc("Test your regular expressions against sample text");

        const content = setting.controlEl;
        content.addClass("similar-notes-regexp-tester-content");

        const inputContainer = content.createDiv(
            "similar-notes-test-input-container"
        );
        const outputContainer = content.createDiv(
            "similar-notes-test-output-container"
        );

        inputContainer
            .createDiv("similar-notes-test-label")
            .setText("Input text:");
        outputContainer
            .createDiv("similar-notes-test-label")
            .setText("Result (content that will be indexed):");

        const input = inputContainer.createEl("textarea");
        input.rows = 8;
        input.cols = 30;
        input.placeholder =
            "Enter text to test against your regular expressions";
        input.value = settings.regexpTestInputText || "";
        this.inputTextArea = input;

        const output = outputContainer.createEl("textarea");
        output.rows = 8;
        output.cols = 30;
        output.readOnly = true;
        output.placeholder = "Filtered content will appear here";
        this.outputTextArea = output;

        input.addEventListener("input", () => {
            logRejection(this.settingsService.update({ regexpTestInputText: input.value }), "save regex test text");
            this.run();
        });
    }

    run(): void {
        const input = this.inputTextArea;
        const output = this.outputTextArea;
        if (!input || !output) return;

        // Same steps as indexing, so the preview shows what will be indexed,
        // plus a note for each skipped pattern.
        const { text, errors } = previewIndexedText(
            input.value || "",
            this.settingsService.get()
        );
        output.value = errors.length ? `${errors.join("\n")}\n---\n${text}` : text;
    }

    reset(): void {
        this.inputTextArea = undefined;
        this.outputTextArea = undefined;
    }
}
