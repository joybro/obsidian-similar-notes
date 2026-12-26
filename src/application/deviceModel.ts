import type { App } from "obsidian";
import log from "loglevel";
import { isSameServer } from "@/utils/serverOf";
import type { SimilarNotesSettings } from "./SettingsService";

/**
 * The settings that choose the embedding model. Each device keeps its own:
 * the index is per device, and a model a computer runs can be too heavy for a
 * phone or live on a server the phone cannot reach (model-per-device spec).
 */
const DEVICE_KEYS = [
    "modelProvider", "modelId", "useGPU", "cachedModelInfo",
    "ollamaUrl", "ollamaModel",
    "openaiUrl", "openaiModel", "openaiMaxTokens", "openaiApiKey",
    "geminiModel",
] as const satisfies readonly (keyof SimilarNotesSettings)[];

export type ModelChoice = Partial<Pick<SimilarNotesSettings, (typeof DEVICE_KEYS)[number]>>;

const STORAGE_KEY = "similar-notes-model";

export const isModelChoiceKey = (key: string): boolean => DEVICE_KEYS.some((deviceKey) => deviceKey === key);

/** The model choice in `settings`. A key that is not set is left out. */
export function modelChoiceOf(settings: Partial<SimilarNotesSettings>): ModelChoice {
    return Object.fromEntries(
        DEVICE_KEYS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]])
    );
}

/** `settings` with its whole model choice replaced: what `choice` leaves out is not set. */
export function withModelChoice<T extends Partial<SimilarNotesSettings>>(settings: T, choice: ModelChoice): T {
    const rest = Object.fromEntries(
        Object.entries(settings).filter(([key]) => !isModelChoiceKey(key))
    );
    return { ...rest, ...choice } as T;
}

export const changesModelChoice = (changes: Partial<SimilarNotesSettings>): boolean =>
    Object.keys(changes).some(isModelChoiceKey);

/** This device's choice for this vault, or null before it has one. */
export function readDeviceChoice(app: App): ModelChoice | null {
    const stored: unknown = app.loadLocalStorage(STORAGE_KEY);
    return stored && typeof stored === "object" ? modelChoiceOf(stored) : null;
}

export function writeDeviceChoice(app: App, choice: ModelChoice): void {
    app.saveLocalStorage(STORAGE_KEY, choice);
}

/**
 * The key in the synced file belongs to the server written beside it. It is
 * used here, also after it was replaced on another device, only when this
 * device uses that server; otherwise this device's own key stays. A file
 * without a key does not take it away: the other device may never have had one.
 */
export function withSyncedKey(device: ModelChoice, file: Partial<SimilarNotesSettings>): ModelChoice {
    if (!file.openaiApiKey || !isSameServer(device.openaiUrl, file.openaiUrl)) return device;
    return { ...device, openaiApiKey: file.openaiApiKey };
}

/** Whether the plugin has indexed this vault on this device before. */
export async function hasIndexHere(app: App): Promise<boolean> {
    try {
        const databases = await indexedDB.databases();
        return databases.some(({ name }) => name === `${app.appId}-similar-notes-mtimes`);
    } catch (error) {
        // Cannot tell: leave the model as it is.
        log.warn("Could not list the index databases", error);
        return true;
    }
}
