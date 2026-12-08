import type { SimilarNotesSettings } from "@/application/SettingsService";
import { isDefaultOpenAIUrl } from "@/domain/service/missingApiKey";

type Provider = "builtin" | "ollama" | "openai" | "gemini";

const PROVIDER_LABEL: Record<Exclude<Provider, "builtin">, string> = {
    ollama: "Ollama",
    openai: "OpenAI",
    gemini: "Gemini",
};

export const MODEL_CHANGE_MESSAGE =
    "Your embedding model will be changed and all notes will be reindexed. Do you want to continue?";
export const BUILTIN_DOWNLOAD_MESSAGE =
    "The model will be downloaded from Hugging Face (this might take a while) and all your notes will be reindexed. Do you want to continue?";

function savedModelId(provider: Provider, settings: SimilarNotesSettings): string | undefined {
    if (provider === "builtin") return settings.modelId;
    if (provider === "ollama") return settings.ollamaModel;
    if (provider === "openai") return settings.openaiModel;
    return settings.geminiModel;
}

function openaiLabel(url: string | undefined): string {
    if (isDefaultOpenAIUrl(url)) return "OpenAI";
    try {
        return new URL(url!).host || "configured server";
    } catch {
        return "configured server";
    }
}

/**
 * The confirm dialog's text for Apply Changes. It names only what actually
 * changes: adding a key or a server URL to the same provider and model is not
 * "changing the model", and an empty index is indexed, not reindexed.
 */
export function applyConfirmMessage(params: {
    provider: Provider;
    modelId: string;
    settings: SimilarNotesSettings;
    openaiUrl?: string;
    /** Notes in the current index; undefined when unknown (keeps the model-change text). */
    indexedNoteCount?: number;
}): string {
    const { provider, modelId, settings, indexedNoteCount, openaiUrl } = params;
    // The built-in text is about the download, which happens either way.
    if (provider === "builtin") return BUILTIN_DOWNLOAD_MESSAGE;

    const label = provider === "openai" ? openaiLabel(openaiUrl ?? settings.openaiUrl) : PROVIDER_LABEL[provider];
    if (indexedNoteCount === 0) {
        return `Similar Notes will index your notes with ${label}. Do you want to continue?`;
    }
    const modelChanged =
        provider !== settings.modelProvider || modelId !== savedModelId(provider, settings);
    if (!modelChanged && indexedNoteCount !== undefined) {
        return `Similar Notes will reindex all your notes with ${label}. Do you want to continue?`;
    }
    return MODEL_CHANGE_MESSAGE;
}
