import {
    debounce,
    EditorSuggest,
    type App,
    type Debouncer,
    type Editor,
    type EditorPosition,
    type EditorSuggestContext,
    type EditorSuggestTriggerInfo,
    type HoverParent,
    type HoverPopover,
    Notice,
    type TFile,
} from "obsidian";
import log from "loglevel";
import type { SettingsService } from "@/application/SettingsService";
import type { SimilarNote } from "@/domain/model/SimilarNote";
import type { TextSearchService } from "@/domain/service/TextSearchService";
import { triggerHoverLink } from "./hoverLinkPreview";
import { parseTrigger } from "./semanticLinkTrigger";
import { resolveWikilink } from "./semanticSearchActions";
import { isCloudProvider } from "@/utils/cloudProvider";
import { searchFailureNoticeText } from "@/utils/errorHandling";
import { isTextExcluded } from "@/utils/frontmatterText";

// 1 char is the smallest meaningful semantic query (0 chars = no query to rank
// against). The built-in `[[` opens at 0 chars because it does instant local
// fuzzy matching; a semantic query needs at least something to embed.
export const MIN_SEARCH_LENGTH = 1;
export const DEBOUNCE_MS = 300;

/**
 * Editor suggester that opens on a standalone, configurable trigger (default
 * `;;`), runs a semantic search over the vault, and inserts a `[[wikilink]]` to
 * the selected note. Uses a non-`[[` trigger on purpose: Obsidian's built-in
 * link suggester is index 0 of `editorSuggest.suggests` and always wins on `[[`.
 */
/**
 * Class added to hover popovers spawned from the suggestion popup. The popup
 * (`.suggestion-container`) sits above the default popover layer, so an
 * untagged preview would render behind it — styles.css lifts this class above
 * the popup.
 */
export const SUGGEST_POPOVER_CLASS = "similar-notes-suggest-popover";

export class SemanticLinkSuggest
    extends EditorSuggest<SimilarNote>
    implements HoverParent
{
    private ownedHoverPopover: HoverPopover | null = null;

    /** Lets this suggester own the Page Preview popovers it triggers. */
    get hoverPopover(): HoverPopover | null {
        return this.ownedHoverPopover;
    }

    /** Page Preview assigns here on creation; tag the element for stacking. */
    set hoverPopover(popover: HoverPopover | null) {
        this.ownedHoverPopover = popover;
        popover?.hoverEl?.classList.add(SUGGEST_POPOVER_CLASS);
    }

    /**
     * Trailing debounce over the expensive embedding search. Each keystroke
     * resets the timer; only the last invocation's callback fires, so superseded
     * `getSuggestions` promises are simply left pending (never resolved) rather
     * than resolving to `[]` — returning `[]` would make Obsidian close the
     * popup, causing flicker/disappearance during fast typing.
     */
    private readonly debouncedSearch: Debouncer<
        [EditorSuggestContext, (suggestions: SimilarNote[]) => void],
        void
    >;

    /**
     * The trigger (note, line, trigger column) whose failed search already
     * showed the failure Notice. Like the search modal's once-per-open rule:
     * one Notice while the same `;;` is being typed, not one per keystroke
     * pause; a successful search or a new trigger shows it again. Obsidian
     * closes the popup when a search yields no suggestions, so popup close
     * cannot be the reset point. Leaving the `;;` (no trigger before the
     * cursor, or the query erased below the minimum length) also resets it:
     * a `;;` erased and typed again at the same place is a new attempt, often
     * after the user changed settings, and must not fail silently.
     */
    private failureNoticeTrigger: string | null = null;

    constructor(
        app: App,
        private readonly textSearchService: TextSearchService,
        private readonly settingsService: SettingsService,
        private readonly isExcluded: (path: string) => boolean
    ) {
        super(app);
        this.debouncedSearch = debounce(
            (context: EditorSuggestContext, cb: (suggestions: SimilarNote[]) => void) => {
                const sourcePath = context.file?.path ?? null;
                const triggerKey = `${sourcePath ?? ""}:${context.start?.line}:${context.start?.ch}`;
                void this.runSearch(context.query, sourcePath, triggerKey).then(cb);
            },
            DEBOUNCE_MS,
            true
        );
    }

    onTrigger(
        cursor: EditorPosition,
        editor: Editor,
        file: TFile | null
    ): EditorSuggestTriggerInfo | null {
        const trigger = this.settingsService.get().semanticLinkTrigger;
        const lineUpToCursor = editor.getLine(cursor.line).slice(0, cursor.ch);

        const match = parseTrigger(lineUpToCursor, trigger);
        if (!match || this.mustStayOnDevice(file, editor)) {
            this.leaveTrigger();
            return null;
        }

        return {
            start: { line: cursor.line, ch: match.startCh },
            end: cursor,
            query: match.query,
        };
    }

    getSuggestions(context: EditorSuggestContext): Promise<SimilarNote[]> {
        if (context.query.length < MIN_SEARCH_LENGTH) {
            this.leaveTrigger();
            return Promise.resolve([]);
        }
        // The debounce drops every call but the last; a superseded call's
        // `resolve` is never invoked, so its promise stays pending and Obsidian
        // keeps showing the current suggestions until fresh ones arrive.
        return new Promise((resolve) => {
            this.debouncedSearch(context, resolve);
        });
    }

    /**
     * Whether the note is excluded and the search would send its words to a
     * cloud provider: what follows the trigger is the rest of the note's own
     * line (frontmatter-exclusion spec §2.1). The editor's text is checked as
     * well as the metadata cache, which has not seen a property just typed.
     */
    private mustStayOnDevice(file: TFile | null, editor: Editor): boolean {
        const settings = this.settingsService.get();
        if (!isCloudProvider(settings.modelProvider)) return false;
        if (file && this.isExcluded(file.path)) return true;
        const rules = settings.excludeFrontmatterRules ?? [];
        // Without rules the answer is no; do not read the note on every key.
        return rules.length > 0 && isTextExcluded(editor.getValue(), rules);
    }

    /**
     * The cursor left the `;;` being typed: forget its failure Notice and drop
     * a search still waiting in the debounce, so a stale failure for the old
     * query cannot show a Notice after the user erased it.
     */
    private leaveTrigger(): void {
        this.failureNoticeTrigger = null;
        this.debouncedSearch.cancel();
    }

    private async runSearch(
        query: string,
        sourcePath: string | null,
        triggerKey: string
    ): Promise<SimilarNote[]> {
        try {
            const result = await this.textSearchService.findSimilarNotesFromText(query);
            this.failureNoticeTrigger = null;
            // The note being edited is never a useful link target for itself.
            return result.similarNotes.filter((note) => note.path !== sourcePath);
        } catch (error) {
            log.error("[SemanticLinkSuggest] search failed", error);
            // An empty popup would read as "nothing similar": say the search
            // failed instead, once per trigger.
            if (this.failureNoticeTrigger !== triggerKey) {
                this.failureNoticeTrigger = triggerKey;
                new Notice(searchFailureNoticeText(error));
            }
            return [];
        }
    }

    renderSuggestion(note: SimilarNote, el: HTMLElement): void {
        el.addClass("suggestion-item", "mod-complex");
        const content = el.createDiv({ cls: "suggestion-content" });
        content.createDiv({ cls: "suggestion-title", text: note.title });
        const aux = el.createDiv({ cls: "suggestion-aux" });
        aux.createSpan({
            cls: "suggestion-flair semantic-search-score",
            text: note.similarity.toFixed(2),
        });
        el.addEventListener("mouseover", (event) => {
            triggerHoverLink(
                this.app.workspace,
                event,
                this,
                el,
                note.path,
                this.context?.file?.path ?? ""
            );
        });
    }

    selectSuggestion(note: SimilarNote, _evt: MouseEvent | KeyboardEvent): void {
        const context = this.context;
        if (!context) return;

        const sourcePath = context.file?.path ?? "";
        const wikilink = resolveWikilink(this.app, note.path, sourcePath);
        if (!wikilink) return;

        const inserted = `${wikilink} `;
        context.editor.replaceRange(inserted, context.start, context.end);
        context.editor.setCursor({
            line: context.start.line,
            ch: context.start.ch + inserted.length,
        });
    }
}
