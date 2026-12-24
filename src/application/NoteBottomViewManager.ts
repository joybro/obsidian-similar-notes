import { NoteBottomView } from "@/components/NoteBottomView";
import log from "loglevel";
import type { App, MarkdownView, WorkspaceLeaf } from "obsidian";
import type { Observable } from "rxjs";
import { BaseViewManager } from "./BaseViewManager";
import { BottomPanelAnchor, findEmbeddedBacklinks } from "./BottomPanelAnchor";
import type { SimilarNoteCoordinator } from "./SimilarNoteCoordinator";
import type { ViewCreationConfig } from "./ViewManager";
import { logRejection } from "@/utils/logRejection";

/**
 * ViewManager specifically for NoteBottomView instances
 */
export class NoteBottomViewManager extends BaseViewManager<NoteBottomView> {
    constructor(
        app: App,
        private similarNoteCoordinator: SimilarNoteCoordinator,
        initialShowAtBottom: boolean,
        showAtBottomChanges$: Observable<boolean>
    ) {
        // Create a reference that can be updated
        let currentShowAtBottom = initialShowAtBottom;

        const config: ViewCreationConfig<NoteBottomView> = {
            shouldCreateView: (markdownView: MarkdownView) => {
                return currentShowAtBottom && !!markdownView.file;
            },

            createView: async (markdownView: MarkdownView) => {
                return this.createAndAttachNoteBottomView(markdownView);
            },

            onSettingsChange: () => {
                // This will be handled by our subscription below
            }
        };

        super(app, config);

        // Listen for showAtBottom changes
        showAtBottomChanges$.subscribe((newShowAtBottom) => {
            currentShowAtBottom = newShowAtBottom; // Update the closure variable
            this.handleShowAtBottomChange(newShowAtBottom);
        });
    }

    private async createAndAttachNoteBottomView(
        view: MarkdownView
    ): Promise<NoteBottomView | null> {
        try {
            // Validate prerequisites
            if (!view.file) {
                // No file open in this view - this is normal
                return null;
            }

            // Obsidian's "Linked mentions" in the editor or the reading view
            const embeddedBacklinks = findEmbeddedBacklinks(view);

            if (!embeddedBacklinks?.parentElement) {
                // Some views might not have backlinks container - this is expected
                return null;
            }

            const noteBottomView = new NoteBottomView(
                this.app.workspace,
                this.app.vault.getName(),
                view,
                embeddedBacklinks.parentElement,
                this.similarNoteCoordinator.getNoteBottomViewModelObservable(),
                this.similarNoteCoordinator
            );

            // Sit right before the backlinks, following them across mode switches
            noteBottomView.keepAnchored(
                new BottomPanelAnchor(view, noteBottomView.getContainerEl())
            );

            return noteBottomView;
        } catch (error) {
            log.error("Error creating NoteBottomView:", error);
            // Return null instead of throwing to allow graceful degradation
            return null;
        }
    }

    /**
     * A pane left before its new note's results arrived still has the rows of
     * the note before: going to another pane sends no layout-change, so the
     * panels look at their note again here too.
     */
    async onActiveLeafChange(leaf: WorkspaceLeaf | null): Promise<void> {
        await super.onActiveLeafChange(leaf);
        this.lookAtNotesAgain();
    }

    /**
     * A note opened in a pane beside the active one, or the active note opened
     * in another pane, sends no file-open: the panels look at their note again.
     */
    async onLayoutChange(): Promise<void> {
        await super.onLayoutChange();
        this.lookAtNotesAgain();
    }

    private lookAtNotesAgain(): void {
        for (const view of this.getManagedViews().values()) view.lookAtNoteAgain();
    }

    private handleShowAtBottomChange(showAtBottom: boolean): void {
        if (showAtBottom) {
            // Re-create views for all open markdown leaves
            logRejection(this.recreateAllViews(), "recreate bottom views");
        } else {
            // Remove all bottom views
            this.removeAllViews();
        }
    }
}