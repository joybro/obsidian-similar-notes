import log from "loglevel";
import type { RequestUrlResponse } from "obsidian";
import { withUnreachableAdvice, type UnreachableAdvice } from "@/utils/noConnection";
import { requestUrlWithTimeout } from "@/utils/requestWithTimeout";

// An Ollama server usually runs on the user's own machine or network, so the
// server is what to check, not the internet connection.
const OLLAMA_UNREACHABLE: UnreachableAdvice = {
    text: "couldn't reach the model server. If you use Ollama, check that it's running.",
    check: "server",
};

export interface OllamaModel {
    name: string;
    model: string;
    size: number;
    digest: string;
    details: {
        parent_model: string;
        format: string;
        family: string;
        families: string[];
        parameter_size: string;
        quantization_level: string;
    };
    expires_at: string;
    size_vram: number;
}

export interface OllamaModelsResponse {
    models: OllamaModel[];
}

export interface OllamaEmbeddingRequest {
    model: string;
    input: string | string[];
    // truncate the end of over-long input to fit the model context instead of
    // erroring (the modern /api/embed default; we set it explicitly). See #46.
    truncate: boolean;
}

export interface OllamaEmbeddingResponse {
    embeddings: number[][];
}

/** The parts of Ollama's /api/show response this client reads. */
interface OllamaShowResponse {
    details?: {
        parameter_size?: string;
        quantization_level?: string;
        family?: string;
    };
    model_info?: Record<string, number | string | undefined>;
}

export interface OllamaModelInfo {
    parameterSize: string;      // e.g., "566.70M"
    quantizationLevel: string;  // e.g., "F16"
    family: string;             // e.g., "bert"
    embeddingLength?: number;   // e.g., 1024
    contextLength?: number;     // e.g., 8192
}

export interface OllamaModelWithEmbeddingInfo {
    name: string;
    isEmbeddingModel: boolean;
}

// Known embedding model families
const EMBEDDING_MODEL_FAMILIES = ['bert', 'nomic-bert'];

/**
 * Check if a model is an embedding model based on family or name
 */
function isEmbeddingModel(model: OllamaModel): boolean {
    const family = model.details?.family?.toLowerCase() || '';
    const name = model.name.toLowerCase();

    // Check by family
    if (EMBEDDING_MODEL_FAMILIES.some(f => family.includes(f))) {
        return true;
    }

    // Check by name (e.g., nomic-embed-text, mxbai-embed-large)
    if (name.includes('embed')) {
        return true;
    }

    return false;
}

/**
 * Ollama calls go through Obsidian's requestUrl, not the browser fetch:
 * requestUrl is not subject to CORS, so a phone or a desktop pointing at a LAN
 * Ollama server does not need OLLAMA_ORIGINS set, and it is what Obsidian's
 * plugin review asks for. `throw: false` keeps the status checks below in
 * charge of 4xx/5xx instead of requestUrl throwing. The call goes through
 * requestUrlWithTimeout: requestUrl alone never gives up on a stalled server.
 */
function ollamaRequest(url: string, body?: string): Promise<RequestUrlResponse> {
    return requestUrlWithTimeout(
        body === undefined
            ? { url, method: "GET", throw: false }
            : {
                url,
                method: "POST",
                contentType: "application/json",
                body,
                throw: false,
            }
    );
}

function readArchNumber(
    modelInfo: Record<string, number | string | undefined>,
    field: string
): number | undefined {
    const arch = modelInfo["general.architecture"];
    const keys =
        typeof arch === "string"
            ? [`${arch}.${field}`]
            : Object.keys(modelInfo).filter((k) => k.endsWith(`.${field}`));
    for (const key of keys) {
        const value = modelInfo[key];
        if (typeof value === "number" && value > 0) return value;
    }
    return undefined;
}

function isOk(response: RequestUrlResponse): boolean {
    return response.status >= 200 && response.status < 300;
}

export class OllamaClient {
    private baseUrl: string;

    constructor(baseUrl = "http://localhost:11434") {
        this.baseUrl = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    }

    /**
     * Fetch available models from Ollama server
     */
    async getModels(): Promise<OllamaModel[]> {
        try {
            const response = await ollamaRequest(`${this.baseUrl}/api/tags`);
            
            if (!isOk(response)) {
                throw new Error(`Failed to fetch models: HTTP ${response.status}`);
            }
            
            const data = response.json as OllamaModelsResponse;
            
            if (!data.models || !Array.isArray(data.models)) {
                log.warn("Ollama API returned invalid models data", data);
                return [];
            }
            
            return data.models;
        } catch (error) {
            log.error("Failed to fetch Ollama models", error);
            throw error;
        }
    }

    /**
     * Get model names only (convenience method)
     */
    async getModelNames(): Promise<string[]> {
        const models = await this.getModels();
        return models.map(model => model.name);
    }

    /**
     * Get models with embedding model classification
     */
    async getModelsWithEmbeddingInfo(): Promise<OllamaModelWithEmbeddingInfo[]> {
        const models = await this.getModels();
        return models.map(model => ({
            name: model.name,
            isEmbeddingModel: isEmbeddingModel(model)
        }));
    }

    /**
     * Generate embeddings for the given text
     */
    async generateEmbedding(model: string, text: string): Promise<number[]> {
        try {
            // Debug logging: track text length and request details
            const textLength = text.length;
            const textByteSize = new Blob([text]).size;
            log.debug(`[Ollama] Generating embedding - text length: ${textLength} chars, ${textByteSize} bytes`);

            // Use the modern /api/embed endpoint with truncate:true. The legacy
            // /api/embeddings endpoint rejects any input longer than the model
            // context with HTTP 500 "input length exceeds the context length"
            // (it has no truncate option), which made token-dense notes fail to
            // index (#46). /api/embed truncates the overflow instead of erroring.
            const requestBody = JSON.stringify({
                model,
                input: text,
                truncate: true,
            });
            const requestSize = new Blob([requestBody]).size;
            log.debug(`[Ollama] Request payload size: ${requestSize} bytes`);

            const startTime = Date.now();
            const response = await ollamaRequest(`${this.baseUrl}/api/embed`, requestBody);
            const elapsed = Date.now() - startTime;

            if (!isOk(response)) {
                const errorText = response.text;
                log.error(`[Ollama] Embedding failed after ${elapsed}ms - status: ${response.status}, text length: ${textLength}, request size: ${requestSize} bytes`);
                throw new Error(`Failed to generate embedding: HTTP ${response.status}. ${errorText}`);
            }

            log.debug(`[Ollama] Embedding successful in ${elapsed}ms`);
            const data = response.json as OllamaEmbeddingResponse;

            if (
                !data.embeddings ||
                !Array.isArray(data.embeddings) ||
                data.embeddings.length === 0 ||
                !Array.isArray(data.embeddings[0])
            ) {
                throw new Error("Invalid embedding response from Ollama");
            }

            return data.embeddings[0];
        } catch (error) {
            log.error("Failed to generate embedding", error);
            throw withUnreachableAdvice(error, OLLAMA_UNREACHABLE);
        }
    }

    /**
     * Generate embeddings for a batch of inputs in a single /api/embed request.
     * Ollama returns one embedding per input, in order. Batching cuts the HTTP
     * round-trips from one-per-chunk to a few-per-note (#46 fast-follow); the
     * caller is responsible for keeping each batch's payload transport-safe.
     */
    async generateEmbeddings(model: string, inputs: string[]): Promise<number[][]> {
        try {
            const requestBody = JSON.stringify({
                model,
                input: inputs,
                truncate: true,
            });
            const requestSize = new Blob([requestBody]).size;
            log.debug(`[Ollama] Embedding batch of ${inputs.length} input(s), payload ${requestSize} bytes`);

            const startTime = Date.now();
            const response = await ollamaRequest(`${this.baseUrl}/api/embed`, requestBody);
            const elapsed = Date.now() - startTime;

            if (!isOk(response)) {
                const errorText = response.text;
                log.error(`[Ollama] Batch embedding failed after ${elapsed}ms - status: ${response.status}, inputs: ${inputs.length}, request size: ${requestSize} bytes`);
                throw new Error(`Failed to generate embedding: HTTP ${response.status}. ${errorText}`);
            }

            log.debug(`[Ollama] Batch embedding successful in ${elapsed}ms`);
            const data = response.json as OllamaEmbeddingResponse;

            // The embedding count MUST match the input count: NoteIndexingService
            // maps embeddings back to chunks by array index, so a short or
            // misshapen response would silently misalign vectors with chunks.
            if (
                !data.embeddings ||
                !Array.isArray(data.embeddings) ||
                data.embeddings.length !== inputs.length ||
                !data.embeddings.every((e) => Array.isArray(e))
            ) {
                throw new Error(
                    `Invalid embedding response from Ollama (expected ${inputs.length} embeddings, got ${data.embeddings?.length})`
                );
            }

            return data.embeddings;
        } catch (error) {
            log.error("Failed to generate batch embeddings", error);
            throw withUnreachableAdvice(error, OLLAMA_UNREACHABLE);
        }
    }

    /**
     * Get detailed information about a specific model
     */
    async getModelInfo(modelName: string): Promise<OllamaModelInfo | null> {
        try {
            const response = await ollamaRequest(
                `${this.baseUrl}/api/show`,
                JSON.stringify({ name: modelName })
            );

            if (!isOk(response)) {
                log.warn(`Failed to get model info for ${modelName}: HTTP ${response.status}`);
                return null;
            }

            const data = response.json as OllamaShowResponse;

            const details = data.details ?? {};
            const modelInfo = data.model_info ?? {};

            // model_info keys are prefixed by the architecture, which
            // general.architecture names ("bert", "nomic-bert" with a hyphen,
            // "llama", ...). Reading that prefix instead of a fixed key list
            // finds nomic-embed-text's context length, which the old
            // "nomic_bert." key never matched.
            const embeddingLength = readArchNumber(modelInfo, "embedding_length");
            const contextLength = readArchNumber(modelInfo, "context_length");

            return {
                parameterSize: details.parameter_size || 'unknown',
                quantizationLevel: details.quantization_level || 'unknown',
                family: details.family || 'unknown',
                embeddingLength,
                contextLength
            };
        } catch (error) {
            log.error(`Failed to get model info for ${modelName}`, error);
            return null;
        }
    }

    /**
     * Test connection to Ollama server by checking if API is accessible.
     * False when no server answered. A server that answered with an HTTP error
     * is also false, or throws with `throwOnErrorStatus`; that error has the
     * shape of an embedding failure, which errorHandling reads the status from.
     */
    async testConnection(throwOnErrorStatus = false): Promise<boolean> {
        let response: RequestUrlResponse;
        try {
            response = await ollamaRequest(`${this.baseUrl}/api/tags`);
        } catch (error) {
            log.error("Failed to connect to Ollama server", error);
            return false;
        }
        if (throwOnErrorStatus && !isOk(response)) {
            throw new Error(`Failed to generate embedding: HTTP ${response.status}. ${response.text}`);
        }
        return isOk(response);
    }

    /**
     * Test if a specific model is available and can generate embeddings
     */
    async testModel(modelName: string): Promise<boolean> {
        try {
            // Try to generate a simple embedding
            await this.generateEmbedding(modelName, "test");
            return true;
        } catch (error) {
            log.error(`Failed to test model ${modelName}`, error);
            return false;
        }
    }

    /**
     * Update the base URL
     */
    setBaseUrl(url: string): void {
        this.baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
    }

    /**
     * Get the current base URL
     */
    getBaseUrl(): string {
        return this.baseUrl;
    }
}