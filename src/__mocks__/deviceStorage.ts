/** Obsidian's per-device storage (`app.loadLocalStorage`), empty at first. For plugin stand-ins. */
export function deviceStorage() {
    const stored = new Map<string, string>();
    return {
        loadLocalStorage: (key: string): unknown => JSON.parse(stored.get(key) ?? "null"),
        saveLocalStorage: (key: string, data: unknown) => { stored.set(key, JSON.stringify(data)); },
    };
}
