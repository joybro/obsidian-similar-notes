import log from "loglevel";
import { splitIntoBatches } from "@/utils/batching";
import { requestUrlWithTimeout } from "@/utils/requestWithTimeout";
import { withUnreachableAdvice, type UnreachableAdvice } from "@/utils/noConnection";
import { isDefaultOpenAIUrl } from "@/domain/service/missingApiKey";

/**
 * Inputs per /embeddings request. OpenAI allows at most 2048 inputs and
 * 300,000 tokens summed across them; chunks are at most 512 tokens (semantic
 * chunk size), so 256 inputs stay near 131k tokens, leaving room for token
 * estimates that undercount. Compatible servers with smaller limits also
 * benefit. See docs/cloud-embedding-batch-cap-spec.md.
 */
export const OPENAI_MAX_BATCH_INPUTS = 256;

export interface OpenAIEmbeddingRequest {
    model: string;
    input: string | string[];
}

export interface OpenAIEmbeddingData {
    object: "embedding";
    index: number;
    embedding: number[];
}

export interface OpenAIUsage {
    prompt_tokens: number;
    total_tokens: number;
}

export interface OpenAIEmbeddingResponse {
    object: "list";
    data: OpenAIEmbeddingData[];
    model: string;
    usage?: OpenAIUsage;
}

export interface OpenAIEmbeddingResult {
    embedding: number[];
    usage?: OpenAIUsage;
}

export interface OpenAIBatchEmbeddingResult {
    embeddings: number[][];
    usage?: OpenAIUsage;
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export class OpenAIClient {
    private baseUrl: string;
    private apiKey?: string;

    constructor(baseUrl: string = DEFAULT_BASE_URL, apiKey?: string) {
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
     * What to check when no server answered. OpenAI's own address is fixed,
     * so the internet connection is the cause; an address the user typed (a
     * self-hosted server, a typo) may itself be wrong or the server down.
     */
    private unreachableAdvice(): UnreachableAdvice {
        if (isDefaultOpenAIUrl(this.baseUrl)) {
            return {
                text: "couldn't reach the OpenAI server. Check your internet connection.",
                check: "internet",
            };
        }
        return {
            text: `couldn't reach the server at ${this.baseUrl}. Check the server URL and that the server is running.`,
            check: "server",
        };
    }

    /**
     * Build headers for API requests
     */
    private buildHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };

        if (this.apiKey) {
            headers["Authorization"] = `Bearer ${this.apiKey}`;
        }

        return headers;
    }

    /**
     * Generate embedding for a single text
     */
    async embedText(model: string, text: string): Promise<OpenAIEmbeddingResult> {
        try {
            const textLength = text.length;
            log.debug(`[OpenAI] Generating embedding - text length: ${textLength} chars`);

            const startTime = Date.now();
            const response = await requestUrlWithTimeout({
                url: `${this.baseUrl}/embeddings`,
                method: "POST",
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    model,
                    input: text,
                }),
                throw: false,
            });
            const elapsed = Date.now() - startTime;

            if (response.status >= 400) {
                log.error(`[OpenAI] Embedding failed after ${elapsed}ms - status: ${response.status}`);
                throw new Error(`Failed to generate embedding: ${response.status}. ${response.text}`);
            }

            log.debug(`[OpenAI] Embedding successful in ${elapsed}ms`);
            const data = response.json as OpenAIEmbeddingResponse;

            if (!data.data || !Array.isArray(data.data) || data.data.length === 0) {
                throw new Error("Invalid embedding response from OpenAI: missing data array");
            }

            const embeddingData = data.data[0];
            if (!embeddingData.embedding || !Array.isArray(embeddingData.embedding)) {
                throw new Error("Invalid embedding response from OpenAI: missing embedding");
            }

            return {
                embedding: embeddingData.embedding,
                usage: data.usage,
            };
        } catch (error) {
            log.error("Failed to generate embedding with OpenAI:", error);
            throw withUnreachableAdvice(error, this.unreachableAdvice());
        }
    }

    /**
     * Generate embeddings for multiple texts in batch
     */
    async embedTexts(model: string, texts: string[]): Promise<OpenAIBatchEmbeddingResult> {
        if (texts.length === 0) {
            return { embeddings: [] };
        }

        // Sequential sub-batches; any failure rejects the whole call so the
        // note goes through the normal retry path, never half-indexed.
        const embeddings: number[][] = [];
        let usage: OpenAIUsage | undefined;
        for (const batch of splitIntoBatches(texts, OPENAI_MAX_BATCH_INPUTS)) {
            const result = await this.embedBatch(model, batch);
            embeddings.push(...result.embeddings);
            if (result.usage) {
                usage = {
                    prompt_tokens: (usage?.prompt_tokens ?? 0) + result.usage.prompt_tokens,
                    total_tokens: (usage?.total_tokens ?? 0) + result.usage.total_tokens,
                };
            }
        }
        return { embeddings, usage };
    }

    private async embedBatch(model: string, texts: string[]): Promise<OpenAIBatchEmbeddingResult> {
        try {
            log.debug(`[OpenAI] Generating batch embeddings - ${texts.length} texts`);

            const startTime = Date.now();
            const response = await requestUrlWithTimeout({
                url: `${this.baseUrl}/embeddings`,
                method: "POST",
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    model,
                    input: texts,
                }),
                throw: false,
            });
            const elapsed = Date.now() - startTime;

            if (response.status >= 400) {
                log.error(`[OpenAI] Batch embedding failed after ${elapsed}ms - status: ${response.status}`);
                throw new Error(`Failed to generate embeddings: ${response.status}. ${response.text}`);
            }

            log.debug(`[OpenAI] Batch embedding successful in ${elapsed}ms`);
            const data = response.json as OpenAIEmbeddingResponse;

            if (!data.data || !Array.isArray(data.data)) {
                throw new Error("Invalid embedding response from OpenAI: missing data array");
            }

            // Sort by index to ensure correct order
            const sortedData = [...data.data].sort((a, b) => a.index - b.index);
            const embeddings = sortedData.map((d) => d.embedding);

            return {
                embeddings,
                usage: data.usage,
            };
        } catch (error) {
            log.error("Failed to generate batch embeddings with OpenAI:", error);
            throw withUnreachableAdvice(error, this.unreachableAdvice());
        }
    }

    /**
     * Test connection to the OpenAI-compatible server with a specific model
     */
    async testConnection(model: string): Promise<boolean> {
        try {
            await this.embedText(model, "test");
            return true;
        } catch (error) {
            log.error("Failed to test OpenAI connection:", error);
            return false;
        }
    }

    /**
     * Update the base URL
     */
    setBaseUrl(url: string): void {
        this.baseUrl = this.normalizeUrl(url);
    }

    /**
     * Get the current base URL
     */
    getBaseUrl(): string {
        return this.baseUrl;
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
