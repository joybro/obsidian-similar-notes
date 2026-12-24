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
        const links = this.extractLinks(file);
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
        const linkRecords = this.app.metadataCache.resolvedLinks[path];
        return linkRecords ? Object.keys(linkRecords) : [];
    }

    private extractLinks(file: TFile): string[] {
        const linkRecords = this.app.metadataCache.resolvedLinks[file.path];
        return linkRecords ? Object.keys(linkRecords) : [];
    }

    private async readContentWithoutFrontmatter(file: TFile): Promise<string> {
        const raw = await this.app.vault.cachedRead(file);
        const cache = this.app.metadataCache.getFileCache(file);

        // Not parsed by the app yet: find the block in the text.
        if (!cache) return splitFrontmatter(raw).body;
        if (!cache.frontmatterPosition) return raw;

        const { end } = cache.frontmatterPosition;
        const lines = raw.split("\n");

        return lines.slice(end.line + 1).join("\n");
    }
}
