import type { App, WorkspaceLeaf } from "obsidian";
import { filter, map } from "rxjs";
import { logRejection } from "@/utils/logRejection";
import { NoteBottomViewManager } from "./NoteBottomViewManager";
import type { SettingsService } from "./SettingsService";
import type { SimilarNoteCoordinator } from "./SimilarNoteCoordinator";
import { getTargetFile, rememberCard } from "@/utils/viewUtils";

/** Longer than Obsidian takes from a layout-change to the file-open that goes with it. */
const FILE_OPEN_WAIT_MS = 200;

export class LeafViewCoordinator {
    private frontCheck?: number;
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

    /**
     * A tab closed while a sidebar has the focus brings another note to the
     * front without a file-open.
     */
    async onLayoutChange(): Promise<void> {
        window.clearTimeout(this.frontCheck);
        this.frontCheck = window.setTimeout(() => {
            logRejection(this.followNoteInFront(), "follow the note in front");
        }, FILE_OPEN_WAIT_MS);
        await this.noteBottomViewManager.onLayoutChange();
    }

    /** Searches only when it is not the note opened last. Before the first file-open the startup does that. */
    private async followNoteInFront(): Promise<void> {
        const { workspace } = this.app;
        const file = getTargetFile(workspace) ?? workspace.getActiveFile();
        const note = file?.extension === "md" ? file : null;
        const last = this.similarNoteCoordinator.openedLast();
        if (last !== undefined && note !== last) await this.similarNoteCoordinator.onFileOpen(note);
    }

    async onUnload(): Promise<void> {
        window.clearTimeout(this.frontCheck);
        await this.noteBottomViewManager.onUnload();
    }
}
