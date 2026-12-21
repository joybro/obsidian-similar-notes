import type { MarkdownView } from "obsidian";

const BACKLINKS_SELECTOR = ".embedded-backlinks";

// Not in Obsidian's public types: the reading view renderer's footer section.
interface PreviewFooterHost {
    previewMode?: { renderer?: { footer?: { el?: HTMLElement } } };
}

function previewFooterEl(view: MarkdownView): HTMLElement | null {
    return (view as unknown as PreviewFooterHost).previewMode?.renderer?.footer?.el ?? null;
}

/**
 * Obsidian keeps one "Linked mentions" element per note and moves it between
 * the editing view (`.cm-sizer`) and the reading view footer (`.mod-footer`,
 * off the page until the reading view is drawn) when the note switches modes.
 */
export function findEmbeddedBacklinks(view: MarkdownView): HTMLElement | null {
    return (
        view.containerEl.querySelector<HTMLElement>(BACKLINKS_SELECTOR) ??
        previewFooterEl(view)?.querySelector<HTMLElement>(BACKLINKS_SELECTOR) ??
        null
    );
}

/**
 * Keeps the bottom panel right before the note's backlinks in whichever mode
 * the note is shown. Placing it once at creation left it in the hidden editor
 * after a switch to the reading view (host integration spec, section 5).
 */
export class BottomPanelAnchor {
    private observer: MutationObserver;

    constructor(
        private view: MarkdownView,
        private panelEl: HTMLElement
    ) {
        this.place();
        this.observer = new MutationObserver(() => this.place());
        this.observer.observe(view.containerEl, { childList: true, subtree: true });
        const footerEl = previewFooterEl(view);
        if (footerEl) {
            this.observer.observe(footerEl, { childList: true });
        }
    }

    isPlaced(): boolean {
        const backlinks = findEmbeddedBacklinks(this.view);
        return !!backlinks && this.panelEl.nextSibling === backlinks;
    }

    disconnect(): void {
        this.observer.disconnect();
    }

    private place(): void {
        const backlinks = findEmbeddedBacklinks(this.view);
        // Only move when out of place: moving fires the observer again.
        if (!backlinks?.parentElement || this.panelEl.nextSibling === backlinks) {
            return;
        }
        backlinks.parentElement.insertBefore(this.panelEl, backlinks);
    }
}
