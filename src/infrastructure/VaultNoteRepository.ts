import { Note } from "@/domain/model/Note";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import { splitFrontmatter } from "@/utils/frontmatterText";
import type { App, TFile } from "obsidian";

/**
 * The text after line `line` (0-based), with line ends counted the way
 * Obsidian counts them for `frontmatterPosition`: `\r\n`, `\n` or a lone
 * `\r` each end one line. Splitting on `\n` alone counts fewer lines than
 * Obsidian when the frontmatter holds a lone `\r` (a file saved with old Mac
 * line ends), and the cut then lands past the end of the note: its whole
 * text was left out of the index.
 */
export function textAfterLine(raw: string, line: number): string {
    const lineEnd = /\r\n|\n|\r/g;
    for (let i = 0; i <= line; i++) {
        if (!lineEnd.exec(raw)) return "";
    }
    return raw.slice(lineEnd.lastIndex);
}

export class VaultNoteRepository implements NoteRepository {
    constructor(private readonly app: App) {}

    async findByFile(
        file: TFile,
        readContentWithoutFrontmatter = false
    ): Promise<Note> {
        const content = readContentWithoutFrontmatter
            ? await this.readContentWithoutFrontmatter(file)
            : await this.app.vault.cachedRead(file);
        const links = this.linksOf(file.path);
        return new Note(file.path, file.basename, content, links);
    }

    async findByPath(
        path: string,
        readContentWithoutFrontmatter = false
    ): Promise<Note | null> {
        const file = this.app.vault.getFileByPath(path);
        if (!file) {
            return null;
        }
        return this.findByFile(file, readContentWithoutFrontmatter);
    }

    async getLinkedPaths(path: string): Promise<string[]> {
        return this.linksOf(path);
    }

    onLinksResolved(
        callback: (path: string, linkedPaths: string[]) => void
    ): () => void {
        const { metadataCache } = this.app;
        const ref = metadataCache.on("resolve", ({ path }) => callback(path, this.linksOf(path)));
        return () => metadataCache.offref(ref);
    }

    private linksOf(path: string): string[] {
        const linkRecords = this.app.metadataCache.resolvedLinks[path];
        return linkRecords ? Object.keys(linkRecords) : [];
    }

    private async readContentWithoutFrontmatter(file: TFile): Promise<string> {
        const raw = await this.app.vault.cachedRead(file);
        const cache = this.app.metadataCache.getFileCache(file);

        // Not parsed by the app yet: find the block in the text.
        if (!cache) return splitFrontmatter(raw).body;
        if (!cache.frontmatterPosition) return raw;

        return textAfterLine(raw, cache.frontmatterPosition.end.line);
    }
}
