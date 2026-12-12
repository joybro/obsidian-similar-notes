import { NoteChunk } from "@/domain/model/NoteChunk";

/**
 * Builds the texts for one note's embedding batch: every body chunk, then the
 * title vector last (title-vector spec). Chunk 0 carries the title so the
 * title is searchable inside the body vector too.
 */
export function buildEmbeddingTexts(
    chunks: NoteChunk[],
    title: string
): string[] {
    const texts = chunks.map((chunk) =>
        chunk.chunkIndex === 0
            ? `${chunk.title}\n\n${chunk.content}`
            : chunk.content
    );
    if (title) {
        texts.push(title);
    }
    return texts;
}

/**
 * Maps a batch's embeddings back to the chunks that produced them, in the
 * order buildEmbeddingTexts laid them out (body chunks, then the title row).
 */
export function attachEmbeddings(
    path: string,
    chunks: NoteChunk[],
    title: string,
    embeddings: number[][]
): NoteChunk[] {
    const noteChunks = chunks.map((chunk, index) =>
        chunk.withEmbedding(embeddings[index])
    );
    if (title) {
        noteChunks.push(
            NoteChunk.titleChunk(
                path,
                title,
                chunks.length,
                embeddings[chunks.length]
            )
        );
    }
    return noteChunks;
}
