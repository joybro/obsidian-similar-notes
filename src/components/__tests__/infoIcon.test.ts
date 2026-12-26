import { displayTooltip } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addInfoIcon } from "../infoIcon";

vi.mock("obsidian", async (importOriginal) => ({
    ...(await importOriginal<typeof import("obsidian")>()),
    displayTooltip: vi.fn(),
}));

describe("addInfoIcon", () => {
    beforeEach(() => vi.mocked(displayTooltip).mockClear());

    it("keeps the text out of the name, and shows it on hover and on a press", () => {
        const name = document.createElement("div");
        name.textContent = "Current model";
        addInfoIcon(name, "Not synced.");

        expect(name.textContent).toBe("Current model");
        const icon = name.querySelector("button");
        expect(icon?.getAttribute("aria-label")).toBe("Not synced.");
        expect(displayTooltip).not.toHaveBeenCalled();
        icon?.click();
        expect(displayTooltip).toHaveBeenCalledExactlyOnceWith(icon, "Not synced.");
    });
});
