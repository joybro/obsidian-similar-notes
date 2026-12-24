import { TFile } from "obsidian";

type Listener = (file: TFile, oldPath?: string) => void;

/**
 * A vault that behaves like Obsidian's for these events: a rename changes the
 * path of the same TFile, a deleted file is gone before "delete" is sent.
 */
export class FakeVault {
    readonly files = new Map<string, TFile>();
    readonly titles = new Map<TFile, string>();
    private readonly listeners = new Map<object, [string, Listener]>();

    add(path: string, mtime = 1): TFile {
        const file = Object.assign(new TFile(path), { stat: { mtime, ctime: mtime, size: 1 } });
        this.files.set(path, file);
        return file;
    }
    getFileByPath(path: string): TFile | null {
        return this.files.get(path) ?? null;
    }
    getAbstractFileByPath(path: string): TFile | null {
        return this.getFileByPath(path);
    }
    on(event: string, listener: Listener): object {
        const ref = {};
        this.listeners.set(ref, [event, listener]);
        return ref;
    }
    offref(ref: object): void {
        this.listeners.delete(ref);
    }
    get listenerCount(): number {
        return this.listeners.size;
    }
    rename(oldPath: string, path: string): void {
        const file = this.files.get(oldPath)!;
        this.files.delete(oldPath);
        Object.assign(file, new TFile(path));
        this.files.set(path, file);
        this.send("rename", file, oldPath);
    }
    /** Every note has its new path before the first event; each is found under it from its own event on. */
    renameFolder(moves: Record<string, string>): void {
        const moved = Object.entries(moves).map(([from, to]) => {
            const file = this.files.get(from)!;
            this.files.delete(from);
            return { file: Object.assign(file, new TFile(to)), from, to };
        });
        for (const { file, from, to } of moved) {
            this.files.set(to, file);
            this.send("rename", file, from);
        }
    }
    remove(path: string): void {
        const file = this.files.get(path)!;
        this.files.delete(path);
        this.send("delete", file);
    }
    private send(event: string, file: TFile, oldPath?: string): void {
        for (const [name, listener] of this.listeners.values()) {
            if (name === event) listener(file, oldPath);
        }
    }
}
