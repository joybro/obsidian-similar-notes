import type { EditorView } from "@codemirror/view";
import type { App, Plugin } from "obsidian";
import { resolveNoteLink } from "@/components/semanticSearchActions";

/**
 * Register the editor-drop handler that inserts a link when a
 * Similar Notes recommendation is dragged into the editor. Inserts at the drop
 * position when CodeMirror exposes one, otherwise at the cursor.
 */
export function registerEditorDropHandler(plugin: Plugin): void {
    const app: App = plugin.app;

    plugin.registerEvent(
        app.workspace.on("editor-drop", (evt, editor, info) => {
            // Another handler already took this drop.
            if (evt.defaultPrevented) return;
            const plainText = evt.dataTransfer?.getData("text/plain");

            // A dragged result carries [[full path]], whatever the link settings are
            if (!plainText || !/^\[\[.+\]\]$/.test(plainText)) return;

            // Extract path from [[path]] and write the link the user's settings ask for
            const notePath = plainText.slice(2, -2);
            const linkMarkup = resolveNoteLink(app, notePath, info?.file?.path ?? "");
            if (!linkMarkup) return;

            evt.preventDefault();

            // Try to insert at drop position using CodeMirror's posAtCoords
            // Obsidian's Editor exposes its CodeMirror EditorView as `cm`
            // (not in the public typings).
            const editorView = (info?.editor as { cm?: EditorView } | undefined)?.cm;
            if (editorView?.posAtCoords) {
                const pos = editorView.posAtCoords({
                    x: evt.clientX,
                    y: evt.clientY,
                });
                if (pos !== null) {
                    editorView.dispatch({
                        changes: { from: pos, insert: linkMarkup },
                    });
                    return;
                }
            }

            // Fallback: insert at cursor position
            editor.replaceSelection(linkMarkup);
        })
    );
}
