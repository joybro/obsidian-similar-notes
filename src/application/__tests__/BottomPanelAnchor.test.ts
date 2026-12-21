import { MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";
import { BottomPanelAnchor, findEmbeddedBacklinks } from "../BottomPanelAnchor";

// Mirrors the DOM Obsidian 1.15 builds for one note: the editor's sizer and
// the reading view footer, which is not on the page until the reading view
// is drawn. The one backlinks element lives in whichever mode is shown.
function noteView(startIn: "source" | "preview") {
    const view = new MarkdownView();
    const sizer = document.createElement("div");
    sizer.className = "cm-sizer";
    sizer.appendChild(document.createElement("div")).className = "cm-contentContainer";
    view.containerEl.appendChild(sizer);
    const footerEl = document.createElement("div");
    footerEl.className = "mod-footer mod-ui";
    const backlinks = document.createElement("div");
    backlinks.className = "embedded-backlinks";
    (startIn === "source" ? sizer : footerEl).appendChild(backlinks);
    Object.assign(view, { previewMode: { renderer: { footer: { el: footerEl } } } });
    return { view, sizer, footerEl, backlinks };
}

const mutationsDelivered = () => new Promise((resolve) => setTimeout(resolve, 0));

function panel(): HTMLElement {
    const el = document.createElement("div");
    el.className = "embedded-similar-notes";
    return el;
}

describe("findEmbeddedBacklinks", () => {
    it("finds the backlinks in the editing view", () => {
        const { view, backlinks } = noteView("source");
        expect(findEmbeddedBacklinks(view)).toBe(backlinks);
    });

    it("finds the backlinks in the reading view footer before it is drawn", () => {
        const { view, backlinks } = noteView("preview");
        expect(findEmbeddedBacklinks(view)).toBe(backlinks);
    });

    it("returns null when the note has no backlinks", () => {
        const view = new MarkdownView();
        expect(findEmbeddedBacklinks(view)).toBeNull();
    });
});

describe("BottomPanelAnchor", () => {
    it("places the panel right before the backlinks of a note opened in the reading view", () => {
        const { view, footerEl, backlinks } = noteView("preview");
        const el = panel();

        const anchor = new BottomPanelAnchor(view, el);

        expect(anchor.isPlaced()).toBe(true);
        expect(el.parentElement).toBe(footerEl);
        expect(el.nextSibling).toBe(backlinks);
        anchor.disconnect();
    });

    it("follows the backlinks from the editing view to the reading view and back", async () => {
        const { view, sizer, footerEl, backlinks } = noteView("source");
        const el = panel();
        const anchor = new BottomPanelAnchor(view, el);
        expect(el.parentElement).toBe(sizer);

        footerEl.appendChild(backlinks);
        await mutationsDelivered();
        expect(el.parentElement).toBe(footerEl);
        expect(el.nextSibling).toBe(backlinks);

        sizer.appendChild(backlinks);
        await mutationsDelivered();
        expect(el.parentElement).toBe(sizer);
        expect(el.nextSibling).toBe(backlinks);
        anchor.disconnect();
    });

    it("stops following after disconnect", async () => {
        const { view, sizer, footerEl, backlinks } = noteView("source");
        const el = panel();
        const anchor = new BottomPanelAnchor(view, el);

        anchor.disconnect();
        footerEl.appendChild(backlinks);
        await mutationsDelivered();

        expect(el.parentElement).toBe(sizer);
    });

    it("reports not placed when the note has no backlinks", () => {
        const view = new MarkdownView();
        const anchor = new BottomPanelAnchor(view, panel());
        expect(anchor.isPlaced()).toBe(false);
        anchor.disconnect();
    });
});
