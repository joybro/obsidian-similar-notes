import type { App, WorkspaceLeaf } from "obsidian";
import { filter, map } from "rxjs";
import { NoteBottomViewManager } from "./NoteBottomViewManager";
import type { SettingsService } from "./SettingsService";
import type { SimilarNoteCoordinator } from "./SimilarNoteCoordinator";
import { rememberCard } from "@/utils/viewUtils";

export class LeafViewCoordinator {
    private noteBottomViewManager: NoteBottomViewManager;

    constructor(
        private app: App,
        private similarNoteCoordinator: SimilarNoteCoordinator,
        settingsService: SettingsService
    ) {
        // Extract only showAtBottom-related data from SettingsService
        const initialShowAtBottom = settingsService.get().showAtBottom;
        const showAtBottomChanges$ = settingsService
            .getNewSettingsObservable()
            .pipe(
                // Only emit when showAtBottom actually changes
                filter(changes => changes.showAtBottom !== undefined),
                // The filter above drops undefined
                map(changes => changes.showAtBottom!)
            );

        this.noteBottomViewManager = new NoteBottomViewManager(
            app,
            similarNoteCoordinator,
            initialShowAtBottom,
            showAtBottomChanges$
        );
    }

    async onActiveLeafChange(leaf: WorkspaceLeaf | null): Promise<void> {
        await this.noteBottomViewManager.onActiveLeafChange(leaf);
    }

    /**
     * Render the notes that were already open when services started: attach
     * missing bottom views and emit results for the active file.
     */
    async renderNotesOpenAtStartup(): Promise<void> {
        await this.noteBottomViewManager.attachToOpenLeaves();
        rememberCard(this.app.workspace);
        await this.similarNoteCoordinator.onFileOpen(this.app.workspace.getActiveFile());
    }

    async onLayoutChange(): Promise<void> {
        await this.noteBottomViewManager.onLayoutChange();
    }

    async onUnload(): Promise<void> {
        await this.noteBottomViewManager.onUnload();
    }
}
