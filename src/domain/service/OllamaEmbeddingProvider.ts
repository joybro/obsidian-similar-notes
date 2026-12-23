import log from "loglevel";
import { type Observable, Subject } from "rxjs";
import { OllamaClient } from "@/adapter/ollama";
import {
    handleEmbeddingLoadError,
    isLimitReached,
    temporaryServerFailure,
} from "@/utils/errorHandling";
import { isNoConnectionError } from "@/utils/noConnection";
import { type EmbeddingProvider, type ModelInfo } from "./EmbeddingProvider";

export interface OllamaConfig {
    url: string;
    model: string;
}

// #46: byte-based token counting (countTokens) still undercounts token-dense
// content (tables, numbers, code, file paths), so chunks sized at the model's
// full context length overflowed it and Ollama rejected them. We cap the chunk
// size at this fraction of the model's *real* context length (from /api/show).
// truncate:true on /api/embed is the hard backstop; this factor just keeps
// truncation — and thus silent content loss — rare in practice.
export const CONTEXT_SAFETY_FACTOR = 0.5;

/**
 * Cap the empirically-detected max tokens at a safe fraction of the model's
 * real context length. Returns `detected` unchanged when the context length is
 * unknown (model info unavailable) or when it is already the smaller bound.
 */
export function capMaxTokensToContext(
    detected: number,
    contextLength: number | undefined,
    safety: number = CONTEXT_SAFETY_FACTOR
): number {
    if (!contextLength || contextLength <= 0) {
        return detected;
    }
    return Math.min(detected, Math.floor(contextLength * safety));
}

// #46 fast-follow: a note's chunks are embedded in batched /api/embed requests
// instead of one request per chunk. Each batch's request body is kept under
// this byte budget — the same envelope detectMaxTokens' single-request guard
// uses — so batching never pushes a request past the transport-safe size.
export const BATCH_PAYLOAD_BUDGET_BYTES = 8192;

/**
 * Group texts into consecutive batches whose /api/embed request body
 * (`{model, input, truncate}` as JSON, exactly as OllamaClient sends it)
 * stays within `budgetBytes`. The body is measured, not the raw texts: JSON
 * escapes quotes, backslashes and newlines, so a table or code chunk is
 * larger on the wire than its UTF-8 text. A single text whose own request is
 * over the budget gets its own batch (truncate:true trims it to the model
 * context server-side). Order is preserved so the flattened result aligns 1:1
 * with the input.
 */
export function batchTextsByPayload(
    texts: string[],
    budgetBytes: number = BATCH_PAYLOAD_BUDGET_BYTES,
    model = ""
): string[][] {
    const encoder = new TextEncoder();
    const size = (s: string) => encoder.encode(s).length;
    // Body with an empty input array; each text adds its JSON string, and
    // every text after the first adds one comma.
    const emptyBody = size(JSON.stringify({ model, input: [], truncate: true }));
    const batches: string[][] = [];
    let current: string[] = [];
    let currentBytes = emptyBody;

    for (const text of texts) {
        const bytes = size(JSON.stringify(text));
        if (current.length > 0 && currentBytes + 1 + bytes > budgetBytes) {
            batches.push(current);
            current = [];
            currentBytes = emptyBody;
        }
        currentBytes += (current.length > 0 ? 1 : 0) + bytes;
        current.push(text);
    }
    if (current.length > 0) {
        batches.push(current);
    }
    return batches;
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
    private ollamaClient: OllamaClient;
    private modelId: string | null = null;
    private vectorSize: number | null = null;
    private maxTokens: number | null = null;
    private modelBusy$ = new Subject<boolean>();
    private downloadProgress$ = new Subject<number>();
    private modelError$ = new Subject<string | null>();
    // Set by dispose: a load still waiting on the server then fails quietly,
    // since a newer provider (or none) speaks for the model now.
    private disposed = false;

    constructor(private config: OllamaConfig) {
        this.ollamaClient = new OllamaClient(config.url);
    }

    async loadModel(modelId: string, config?: OllamaConfig): Promise<ModelInfo> {
        const finalConfig = config || this.config;
        log.info("Loading Ollama model", modelId, "from", finalConfig.url);

        // Clear any previous error state
        this.modelError$.next(null);

        // Update client URL if changed
        if (finalConfig.url !== this.config.url) {
            this.ollamaClient.setBaseUrl(finalConfig.url);
            this.config.url = finalConfig.url;
        }

        // Test connection and model availability
        try {
            // A server that answered with an HTTP error throws here: it was
            // reached, so it must not read as "Cannot connect".
            const isConnected = await this.ollamaClient.testConnection(true);
            if (!isConnected) {
                throw new Error(`Cannot connect to Ollama server at ${finalConfig.url}`);
            }

            // Get vector size by testing with a small text
            const testEmbedding = await this.firstEmbedding(modelId);
            this.vectorSize = testEmbedding.length;

            // Detect actual max tokens by testing increasing sizes
            // This works around a bug in Ollama v0.12.5+ where requests >2KB crash
            // Once Ollama is fixed, this will automatically use larger chunks
            const detected = await this.detectMaxTokens(modelId);

            // #46: also cap by the model's real context length. detectMaxTokens
            // probes with clean ASCII filler and only bounds the transport
            // payload, not the context window — so for small-context models the
            // chunk size landed at (or above) the context and token-dense notes
            // overflowed it. contextLength reads the true context from /api/show.
            this.maxTokens = capMaxTokensToContext(
                detected,
                await this.contextLength(modelId)
            );

            this.modelId = modelId;
            this.config.model = modelId;

            log.info("Ollama model loaded successfully", {
                modelId,
                vectorSize: this.vectorSize,
                maxTokens: this.maxTokens
            });

            return {
                vectorSize: this.vectorSize,
                maxTokens: this.maxTokens,
            };
        } catch (error) {
            log.error("Failed to load Ollama model:", error);
            if (this.disposed) {
                throw error;
            }
            
            handleEmbeddingLoadError(error, {
                providerName: "Ollama",
                errorSubject: this.modelError$
            });
        }
    }

    /**
     * The load's first embedding. Only Ollama's own "model ... not found"
     * answer means the model is not installed there; any other failure (a
     * server error, no answer) keeps its error, so the load names its cause.
     */
    private async firstEmbedding(modelId: string): Promise<number[]> {
        try {
            return await this.ollamaClient.generateEmbedding(modelId, "test");
        } catch (error) {
            if (error instanceof Error && /: HTTP 404\b[\s\S]*\bmodel\b[\s\S]*\bnot found/.test(error.message)) {
                throw new Error(`Model ${modelId} is not available on Ollama server`);
            }
            throw error;
        }
    }

    /**
     * The model's context length, undefined when the server does not tell it
     * (another server, an old one). A failure that can pass is not that
     * answer: going on without the bound would index notes in chunks larger
     * than a small-context model reads, so it fails the load, which is tried
     * again (docs/ollama-embedding-sizing-spec.md, "When a size question fails").
     */
    private async contextLength(modelId: string): Promise<number | undefined> {
        try {
            const info = await this.ollamaClient.getModelInfo(modelId, true);
            return info?.contextLength;
        } catch (error) {
            if (temporaryServerFailure(error) || isLimitReached(error) || isNoConnectionError(error)) {
                throw error;
            }
            return undefined;
        }
    }

    async unloadModel(): Promise<void> {
        // Ollama doesn't need explicit unloading, just clear our state
        this.modelId = null;
        this.vectorSize = null;
        this.maxTokens = null;
        log.info("Ollama model unloaded");
    }

    getModelBusy$(): Observable<boolean> {
        return this.modelBusy$.asObservable();
    }

    getDownloadProgress$(): Observable<number> {
        // Ollama models are already downloaded, so always return 100%
        return this.downloadProgress$.asObservable();
    }

    getModelError$(): Observable<string | null> {
        return this.modelError$.asObservable();
    }

    async embedText(text: string): Promise<number[]> {
        if (!this.modelId) {
            throw new Error("Ollama model not loaded");
        }

        this.modelBusy$.next(true);
        try {
            const result = await this.ollamaClient.generateEmbedding(this.modelId, text);
            // Clear error state on success
            this.modelError$.next(null);
            return result;
        } catch (error) {
            log.error("Failed to embed text with Ollama:", error);
            throw error;
        } finally {
            this.modelBusy$.next(false);
        }
    }

    async embedTexts(texts: string[]): Promise<number[][]> {
        if (!this.modelId) {
            throw new Error("Ollama model not loaded");
        }

        this.modelBusy$.next(true);
        try {
            // Embed in payload-bounded batches: Ollama embeds a whole batch in
            // one /api/embed request, cutting HTTP round-trips from one-per-chunk
            // to a few-per-note. Batches run sequentially because Ollama queues
            // requests internally, so parallelism adds no throughput here.
            const results: number[][] = [];
            for (const batch of batchTextsByPayload(
                texts,
                BATCH_PAYLOAD_BUDGET_BYTES,
                this.modelId
            )) {
                const embeddings = await this.ollamaClient.generateEmbeddings(
                    this.modelId,
                    batch
                );
                results.push(...embeddings);
            }
            // Clear error state on success
            this.modelError$.next(null);
            return results;
        } catch (error) {
            log.error("Failed to embed texts with Ollama:", error);
            throw error;
        } finally {
            this.modelBusy$.next(false);
        }
    }

    async countTokens(text: string): Promise<number> {
        // Ollama exposes no token-counting API, so we estimate. We estimate from
        // UTF-8 *byte* length rather than character count: bytes/token is far more
        // stable across scripts (~1.3x spread) than chars/token (~4x), because
        // Hangul/CJK take 3 bytes/char and tokenize to ~1-2 tokens/char while
        // ASCII is 1 byte/char and ~0.25 tokens/char. The old chars/3.5 estimate
        // undercounted CJK ~5x, so chunks blew past the model context and Ollama
        // rejected them (#46-B). Byte-based counting also implicitly bounds the
        // ~8KB payload limit (Ollama v0.12.5+ bug).
        //
        // BYTES_PER_TOKEN is deliberately conservative (rounds chunks *smaller*):
        // the safe failure mode is more chunks, and any residual overflow now
        // surfaces as a visible Errored note rather than silent data loss.
        const BYTES_PER_TOKEN = 2;
        return Math.ceil(new TextEncoder().encode(text).length / BYTES_PER_TOKEN);
    }

    getVectorSize(): number {
        if (!this.vectorSize) {
            throw new Error("Ollama model not loaded");
        }
        return this.vectorSize;
    }

    getMaxTokens(): number {
        if (!this.maxTokens) {
            throw new Error("Ollama model not loaded");
        }
        return this.maxTokens;
    }

    isModelLoaded(): boolean {
        return this.modelId !== null;
    }

    getCurrentModelId(): string | null {
        return this.modelId;
    }

    dispose(): void {
        this.disposed = true;
        this.unloadModel().catch((err) => {
            log.error("Error during Ollama provider disposal:", err);
        });
    }

    /**
     * Detect the maximum tokens supported by the model
     * Tests with increasing sizes to find the actual limit
     * This works around Ollama v0.12.5+ bug where >2KB requests fail.
     * Any failure ends the probe, also one that says nothing about size: the
     * result is then at least 512, which the chunk size never exceeds anyway
     * (docs/ollama-embedding-sizing-spec.md, "When a size question fails").
     */
    private async detectMaxTokens(modelId: string): Promise<number> {
        // Test with increasing sizes to find the actual limit
        // Ollama v0.12.5+ has bugs with larger payloads, but this will auto-adapt when fixed
        const testSizes = [512, 768, 1024, 2048, 4096, 8192];
        let maxWorking = 512; // More realistic fallback based on Ollama bug testing
        const maxPayloadSize = 8192; // bytes

        for (const tokens of testSizes) {
            // Generate realistic test text with varied characters
            // This prevents compression benefits from repeated patterns
            const testChars = tokens * 3.5;
            const testText = this.generateRealisticTestText(Math.floor(testChars));

            // Check payload size before sending. Mirror the real request shape
            // (/api/embed: input + truncate) so the estimate stays accurate.
            const payloadSize = new Blob([JSON.stringify({
                model: modelId,
                input: testText,
                truncate: true,
            })]).size;

            // Skip if payload is too large
            if (payloadSize > maxPayloadSize) {
                log.debug(`[Ollama] Skipping ${tokens} tokens (payload ${payloadSize} bytes exceeds ${maxPayloadSize} bytes limit)`);
                break;
            }

            try {
                await this.ollamaClient.generateEmbedding(modelId, testText);
                maxWorking = tokens;
                log.debug(`[Ollama] Successfully tested ${tokens} tokens (~${testChars} chars, payload ${payloadSize} bytes)`);
            } catch {
                log.info(`[Ollama] Failed at ${tokens} tokens (payload ${payloadSize} bytes), using ${maxWorking} as max`);
                break;
            }
        }

        log.info(`[Ollama] Detected max tokens: ${maxWorking}`);
        return maxWorking;
    }

    /**
     * Generate realistic test text with varied characters
     * Prevents compression from repeated patterns
     */
    private generateRealisticTestText(length: number): string {
        const words = [
            'the', 'quick', 'brown', 'fox', 'jumps', 'over', 'lazy', 'dog',
            'lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing',
            'elit', 'sed', 'do', 'eiusmod', 'tempor', 'incididunt', 'ut', 'labore'
        ];

        let text = '';
        let wordIndex = 0;

        while (text.length < length) {
            text += words[wordIndex % words.length] + ' ';
            wordIndex++;
        }

        return text.substring(0, length);
    }

    /**
     * Update Ollama configuration
     */
    updateConfig(config: Partial<OllamaConfig>): void {
        if (config.url) {
            this.config.url = config.url;
            this.ollamaClient.setBaseUrl(config.url);
        }
        if (config.model) {
            this.config.model = config.model;
        }
    }

    /**
     * Get current configuration
     */
    getConfig(): OllamaConfig {
        return { ...this.config };
    }

    /**
     * Ollama processes requests in a queue internally on the server side
     * Parallel file processing would not improve performance and adds network overhead
     */
    supportsParallelProcessing(): boolean {
        return false;
    }

    /**
     * Ollama is a self-hosted model and doesn't need usage tracking
     */
    supportsUsageTracking(): boolean {
        return false;
    }
}