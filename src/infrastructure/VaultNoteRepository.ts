import { Note } from "@/domain/model/Note";
import type { NoteRepository } from "@/domain/repository/NoteRepository";
import { splitFrontmatter } from "@/utils/frontmatterText";
import type { App, TFile } from "obsidian";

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
        // Not cut at the metadata cache's frontmatterPosition: the entry can be
        // older than the text, and then properties went into the index or the
        // first lines of the note were left out of it.
        return splitFrontmatter(await this.app.vault.cachedRead(file)).body;
    }
}
