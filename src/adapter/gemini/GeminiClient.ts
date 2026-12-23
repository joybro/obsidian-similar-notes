import log from "loglevel";
import { splitIntoBatches } from "@/utils/batching";
import { requestUrlWithTimeout } from "@/utils/requestWithTimeout";
import { withUnreachableAdvice, type UnreachableAdvice } from "@/utils/noConnection";

const GEMINI_UNREACHABLE: UnreachableAdvice = {
    text: "couldn't reach the Gemini server. Check your internet connection.",
    check: "internet",
};

/**
 * Gemini rejects a batchEmbedContents call with more than 100 requests
 * (400 INVALID_ARGUMENT "at most 100 requests can be in one batch"), and the
 * whole batch fails. A note sends all its chunks in one embedTexts call, so a
 * note over 100 chunks would never index. See
 * docs/cloud-embedding-batch-cap-spec.md.
 */
export const GEMINI_MAX_BATCH_REQUESTS = 100;

export interface GeminiEmbedRequest {
    content: {
        parts: Array<{ text: string }>;
    };
    taskType?: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" | "SEMANTIC_SIMILARITY" | "CLASSIFICATION" | "CLUSTERING";
}

export interface GeminiBatchEmbedRequest {
    requests: Array<{
        model: string;
        content: {
            parts: Array<{ text: string }>;
        };
        taskType?: string;
    }>;
}

export interface GeminiEmbedResponse {
    embedding: {
        values: number[];
    };
}

export interface GeminiBatchEmbedResponse {
    embeddings: Array<{
        values: number[];
    }>;
}

export interface GeminiEmbeddingResult {
    embedding: number[];
}

export interface GeminiBatchEmbeddingResult {
    embeddings: number[][];
}

export interface GeminiCountTokensRequest {
    contents: Array<{
        parts: Array<{ text: string }>;
    }>;
}

export interface GeminiCountTokensResponse {
    totalTokens: number;
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export class GeminiClient {
    private baseUrl: string;
    private apiKey?: string;
    // Set once the token-counting model answers 404 (Google retired
    // gemini-2.0-flash-lite on 2026-06-01): later counts use the estimate
    // without sending a request that can only fail.
    private countModelMissing = false;

    constructor(apiKey?: string, baseUrl: string = DEFAULT_BASE_URL) {
        this.baseUrl = this.normalizeUrl(baseUrl);
        this.apiKey = apiKey;
    }

    /**
     * Normalize URL by removing trailing slash
     */
    private normalizeUrl(url: string): string {
        return url.endsWith("/") ? url.slice(0, -1) : url;
    }

    /**
     * Build headers for API requests
     */
    private buildHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };

        if (this.apiKey) {
            headers["x-goog-api-key"] = this.apiKey;
        }

        return headers;
    }

    /**
     * Generate embedding for a single text
     */
    async embedText(model: string, text: string): Promise<GeminiEmbeddingResult> {
        try {
            const textLength = text.length;
            log.debug(`[Gemini] Generating embedding - text length: ${textLength} chars`);

            const startTime = Date.now();
            const response = await requestUrlWithTimeout({
                url: `${this.baseUrl}/models/${model}:embedContent`,
                method: "POST",
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    content: {
                        parts: [{ text }],
                    },
                    taskType: "RETRIEVAL_DOCUMENT",
                }),
                throw: false,
            });
            const elapsed = Date.now() - startTime;

            if (response.status >= 400) {
                log.error(`[Gemini] Embedding failed after ${elapsed}ms - status: ${response.status}`);
                throw new Error(`Failed to generate embedding: ${response.status}. ${response.text}`);
            }

            log.debug(`[Gemini] Embedding successful in ${elapsed}ms`);
            const data = response.json as GeminiEmbedResponse;

            if (!data.embedding || !Array.isArray(data.embedding.values)) {
                throw new Error("Invalid embedding response from Gemini: missing embedding values");
            }

            return {
                embedding: data.embedding.values,
            };
        } catch (error) {
            log.error("Failed to generate embedding with Gemini:", error);
            throw withUnreachableAdvice(error, GEMINI_UNREACHABLE);
        }
    }

    /**
     * Generate embeddings for multiple texts in batch
     */
    async embedTexts(model: string, texts: string[]): Promise<GeminiBatchEmbeddingResult> {
        if (texts.length === 0) {
            return { embeddings: [] };
        }

        // Sequential sub-batches; any failure rejects the whole call so the
        // note goes through the normal retry path, never half-indexed.
        const embeddings: number[][] = [];
        for (const batch of splitIntoBatches(texts, GEMINI_MAX_BATCH_REQUESTS)) {
            const result = await this.embedBatch(model, batch);
            embeddings.push(...result);
        }
        return { embeddings };
    }

    private async embedBatch(model: string, texts: string[]): Promise<number[][]> {
        try {
            log.debug(`[Gemini] Generating batch embeddings - ${texts.length} texts`);

            const startTime = Date.now();
            const response = await requestUrlWithTimeout({
                url: `${this.baseUrl}/models/${model}:batchEmbedContents`,
                method: "POST",
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    requests: texts.map((text) => ({
                        model: `models/${model}`,
                        content: {
                            parts: [{ text }],
                        },
                        taskType: "RETRIEVAL_DOCUMENT",
                    })),
                }),
                throw: false,
            });
            const elapsed = Date.now() - startTime;

            if (response.status >= 400) {
                log.error(`[Gemini] Batch embedding failed after ${elapsed}ms - status: ${response.status}`);
                throw new Error(`Failed to generate embeddings: ${response.status}. ${response.text}`);
            }

            log.debug(`[Gemini] Batch embedding successful in ${elapsed}ms`);
            const data = response.json as GeminiBatchEmbedResponse;

            if (!data.embeddings || !Array.isArray(data.embeddings)) {
                throw new Error("Invalid embedding response from Gemini: missing embeddings array");
            }

            return data.embeddings.map((e) => e.values);
        } catch (error) {
            log.error("Failed to generate batch embeddings with Gemini:", error);
            throw withUnreachableAdvice(error, GEMINI_UNREACHABLE);
        }
    }

    /**
     * Count tokens in a text using Gemini API
     * Uses gemini-2.0-flash-lite model for token counting (fast and cheap)
     */
    async countTokens(text: string): Promise<number> {
        if (this.countModelMissing) return this.estimateTokens(text);
        try {
            const response = await requestUrlWithTimeout({
                url: `${this.baseUrl}/models/gemini-2.0-flash-lite:countTokens`,
                method: "POST",
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    contents: [{ parts: [{ text }] }],
                }),
                throw: false,
            });

            if (response.status === 404) this.countModelMissing = true;
            if (response.status >= 400) {
                log.warn(`[Gemini] countTokens failed - status: ${response.status}, falling back to estimation`);
                return this.estimateTokens(text);
            }

            const data = response.json as GeminiCountTokensResponse;
            return data.totalTokens;
        } catch (error) {
            log.warn("[Gemini] countTokens failed, falling back to estimation:", error);
            return this.estimateTokens(text);
        }
    }

    /**
     * Estimate token count (fallback when API is unavailable)
     */
    private estimateTokens(text: string): number {
        // ASCII-heavy text: ~4 chars per token, CJK-heavy: ~1 char per token
        const asciiRatio = this.getAsciiRatio(text);
        const charsPerToken = asciiRatio > 0.8 ? 4 : 1;
        return Math.ceil(text.length / charsPerToken);
    }

    /**
     * Calculate the ratio of ASCII characters in the text
     */
    private getAsciiRatio(text: string): number {
        if (text.length === 0) return 1;
        let asciiCount = 0;
        for (let i = 0; i < text.length; i++) {
            if (text.charCodeAt(i) < 128) {
                asciiCount++;
            }
        }
        return asciiCount / text.length;
    }

    /**
     * Test connection to the Gemini API with a specific model
     */
    async testConnection(model: string): Promise<boolean> {
        try {
            await this.embedText(model, "test");
            return true;
        } catch (error) {
            log.error("Failed to test Gemini connection:", error);
            return false;
        }
    }

    /**
     * Update the API key
     */
    setApiKey(apiKey: string | undefined): void {
        this.apiKey = apiKey;
    }

    /**
     * Check if API key is set
     */
    hasApiKey(): boolean {
        return !!this.apiKey;
    }
}
