import type { MarkdownView, Workspace } from "obsidian";
import { Component } from "obsidian";
import * as React from "react";
import { type Root, createRoot } from "react-dom/client";
import type { Observable } from "rxjs";
import type { BottomPanelAnchor } from "@/application/BottomPanelAnchor";
import type { RowRefresh } from "@/application/similarNoteResults";
import NoteBottomViewReact, {
    type NoteBottomViewModel,
} from "./NoteBottomViewReact";

export class NoteBottomView extends Component {
    private containerEl: HTMLElement;
    private root: Root;
    private anchor: BottomPanelAnchor | null = null;

    constructor(
        private workspace: Workspace,
        private vaultName: string,
        private leaf: MarkdownView,
        private parentEl: HTMLElement,
        private bottomViewModelSubject$: Observable<NoteBottomViewModel>,
        private rowChanges$: Observable<RowRefresh>
    ) {
        super();
        this.containerEl = parentEl.createDiv({
            cls: "embedded-similar-notes",
        });
        this.root = createRoot(this.containerEl);
        this.render();
    }

    /** Obsidian changed the layout: this pane may show another note now. */
    public onLayoutChange(): void {
        this.render();
    }

    private render(): null {
        this.root.render(
            React.createElement(NoteBottomViewReact, {
                workspace: this.workspace,
                vaultName: this.vaultName,
                leaf: this.leaf,
                bottomViewModelSubject$: this.bottomViewModelSubject$,
                rowChanges$: this.rowChanges$,
                viewType: "bottom",
            })
        );
        return null;
    }

    public getContainerEl(): HTMLElement {
        return this.containerEl;
    }

    public keepAnchored(anchor: BottomPanelAnchor): void {
        this.anchor = anchor;
    }

    public unload(): void {
        this.anchor?.disconnect();
        this.root.unmount();
        this.containerEl.remove();
    }
}
