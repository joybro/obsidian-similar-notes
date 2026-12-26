import { displayTooltip, setIcon, setTooltip } from "obsidian";

/**
 * A small ⓘ after a setting's name. The text stays out of the way: a pointer
 * shows it on hover, and a press shows it where there is no pointer (a phone).
 */
export function addInfoIcon(nameEl: HTMLElement, text: string): void {
    const icon = nameEl.ownerDocument.createElement("button");
    icon.type = "button";
    icon.className = "clickable-icon similar-notes-info-icon";
    setIcon(icon, "info");
    setTooltip(icon, text);
    icon.addEventListener("click", () => displayTooltip(icon, text));
    nameEl.appendChild(icon);
}
