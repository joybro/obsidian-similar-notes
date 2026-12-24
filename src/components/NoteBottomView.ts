import type { MarkdownView, Workspace } from "obsidian";
import { Component } from "obsidian";
import * as React from "react";
import { type Root, createRoot } from "react-dom/client";
import type { Observable } from "rxjs";
import type { BottomPanelAnchor } from "@/application/BottomPanelAnchor";
import NoteBottomViewReact, {
    type NoteBottomViewModel,
    type PaneLists,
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
        private paneLists: PaneLists
    ) {
        super();
        this.containerEl = parentEl.createDiv({
            cls: "embedded-similar-notes",
        });
        this.root = createRoot(this.containerEl);
        this.render();
    }

    /** This pane may show another note now, or may no longer be the active one. */
    public lookAtNoteAgain(): void {
        this.render();
    }

    private render(): null {
        this.root.render(
            React.createElement(NoteBottomViewReact, {
                workspace: this.workspace,
                vaultName: this.vaultName,
                leaf: this.leaf,
                bottomViewModelSubject$: this.bottomViewModelSubject$,
                paneLists: this.paneLists,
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
