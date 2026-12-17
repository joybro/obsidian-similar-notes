# Phase 3 Part 2: Incremental Indexing (Future Implementation)

> Requires a DB schema change, so it will be implemented separately

## Overview

Reduce API cost by re-embedding only the changed chunks:
- If only 1 of 10 chunks changes, 90% of tokens are saved

## Files to Modify

- [IndexedDBChunkStorage.ts](../../src/infrastructure/IndexedDBChunkStorage.ts) - Schema migration
- [NoteChunk.ts](../../src/domain/model/NoteChunk.ts) - Add the `contentHash` field
- [NoteChunkDTO.ts](../../src/domain/model/NoteChunkDTO.ts) - Add the `contentHash` field
- [OramaDatabase.ts](../../src/adapter/orama/OramaDatabase.ts) - Hash computation and storage
- [NoteIndexingService.ts](../../src/application/NoteIndexingService.ts) - Incremental indexing logic

## Implementation Details

### 1. Content Hash Utility

Add to `src/utils/contentComparison.ts`:

```typescript
export async function computeContentHash(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(byte => byte.toString(16).padStart(2, '0')).join('');
}
```

### 2. Schema Migration (IndexedDBChunkStorage.ts)

- Add `contentHash?: string` to `NoteChunkInternal`
- Change `version` from 1 to 2
- No data migration needed because the field is optional

```typescript
export interface NoteChunkInternal {
    // ... existing fields ...
    contentHash?: string;  // NEW - optional for backward compatibility
}

// version = 2
```

### 3. Incremental Indexing Logic (NoteIndexingService.ts)

```typescript
private async processUpdatedNote(path: string) {
    // ... existing note lookup and filtering ...

    const splitted = await this.noteChunkingService.split(filteredNote);
    const existingChunks = await this.noteChunkRepository.getByPath(path);
    const existingChunkMap = new Map(
        existingChunks.map(chunk => [chunk.chunkIndex, chunk])
    );

    const chunksToEmbed: NoteChunk[] = [];
    const chunksToKeep: NoteChunk[] = [];

    for (const newChunk of splitted) {
        const newContentHash = await computeContentHash(newChunk.content);
        const existingChunk = existingChunkMap.get(newChunk.chunkIndex);

        if (existingChunk?.contentHash === newContentHash && existingChunk.embedding.length > 0) {
            chunksToKeep.push(existingChunk);  // reuse the existing embedding
        } else {
            chunksToEmbed.push(newChunk);  // new embedding needed
        }
    }

    log.info(`[NoteIndexingService] ${chunksToKeep.length} reused, ${chunksToEmbed.length} to embed`);

    if (chunksToEmbed.length === 0) return;  // all chunks can be reused

    // generate embeddings only for the changed chunks
    const newEmbeddedChunks = await Promise.all(
        chunksToEmbed.map(async (chunk) => {
            const textToEmbed = chunk.chunkIndex === 0
                ? `${chunk.title}\n\n${chunk.content}`
                : chunk.content;
            return chunk.withEmbedding(await this.embeddingService.embedText(textToEmbed));
        })
    );

    // merge and save
    const allChunks = [...chunksToKeep, ...newEmbeddedChunks]
        .sort((a, b) => a.chunkIndex - b.chunkIndex);

    await this.noteChunkRepository.removeByPath(note.path);
    await this.noteChunkRepository.putMulti(allChunks);
}
```

## Testing

1. Upgrade test with existing IndexedDB data (v1 → v2)
2. Test scenarios for adding/deleting/modifying chunks
3. Check the "X reused, Y to embed" message in the log
