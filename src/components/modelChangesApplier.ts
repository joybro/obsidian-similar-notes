import type { SimilarNotesSettings, SettingsService } from "@/application/SettingsService";
import { isCustomOpenAIModel } from "@/domain/service/openaiModels";
import type { App } from "obsidian";
import type MainPlugin from "../main";
import { applyConfirmMessage } from "./applyConfirmMessage";
import { LoadModelModal } from "./LoadModelModal";
import { fetchAndCacheModelInfo } from "./modelInfoCache";
import { logRejection } from "@/utils/logRejection";

export interface ModelChangesApplierParams {
    plugin: MainPlugin;
    settingsService: SettingsService;
    app: App;
    settings: SimilarNotesSettings;
    tempModelProvider?: "builtin" | "ollama" | "openai" | "gemini";
    tempModelId?: string;
    tempOllamaUrl?: string;
    tempOllamaModel?: string;
    tempUseGPU?: boolean;
    tempOpenaiUrl?: string;
    tempOpenaiApiKey?: string;
    tempOpenaiModel?: string;
    /** Null clears the override; undefined retains the saved setting. */
    tempOpenaiMaxTokens?: number | null;
    tempGeminiApiKey?: string;
    tempGeminiModel?: string;
    /** Notes in the current index, for the confirm text; undefined when unknown. */
    indexedNoteCount?: number;
    onComplete: () => void;
}

/** Counts confirmed applies: only the latest one may save (see applyModelChanges). */
let latestApply = 0;

/**
 * Applies model configuration changes and triggers reindexing
 */
export async function applyModelChanges(params: ModelChangesApplierParams): Promise<void> {
    const {
        plugin,
        settingsService,
        app,
        settings,
        tempModelProvider: provider,
        tempModelId,
        tempOllamaUrl,
        tempOllamaModel,
        tempUseGPU,
        tempOpenaiUrl,
        tempOpenaiApiKey,
        tempOpenaiModel,
        tempOpenaiMaxTokens,
        tempGeminiApiKey,
        tempGeminiModel,
        indexedNoteCount,
        onComplete,
    } = params;

    if (!provider) return;

    const getModelId = () => {
        if (provider === "builtin") return tempModelId || settings.modelId;
        if (provider === "ollama") return tempOllamaModel || "";
        if (provider === "openai") return tempOpenaiModel || "text-embedding-3-small";
        return tempGeminiModel || "gemini-embedding-001";
    };

    const message = applyConfirmMessage({
        provider,
        modelId: getModelId(),
        settings,
        indexedNoteCount,
        openaiUrl: tempOpenaiUrl ?? settings.openaiUrl,
    });

    new LoadModelModal(
        app,
        message,
        async () => {
            const applyId = ++latestApply;
            const modelId = getModelId();
            const cachedModelInfo = await fetchAndCacheModelInfo(
                provider,
                modelId,
                provider === "ollama" ? tempOllamaUrl : undefined
            );

            // The lookup can wait minutes on a stalled server. If the user
            // applied other settings meanwhile, saving these would undo them.
            if (applyId !== latestApply) return;

            const updateData: Partial<SimilarNotesSettings> = {
                modelProvider: provider,
                cachedModelInfo,
            };

            if (provider === "builtin") {
                updateData.modelId = modelId;
                updateData.useGPU = tempUseGPU ?? settings.useGPU;
            } else if (provider === "ollama") {
                updateData.ollamaUrl = tempOllamaUrl;
                updateData.ollamaModel = tempOllamaModel;
            } else if (provider === "openai") {
                updateData.openaiUrl = tempOpenaiUrl ?? settings.openaiUrl;
                updateData.openaiApiKey = tempOpenaiApiKey ?? settings.openaiApiKey;
                updateData.openaiModel = tempOpenaiModel ?? "text-embedding-3-small";
                // For a listed model the field is hidden: keep the saved limit
                // for when the custom model is picked again.
                updateData.openaiMaxTokens =
                    tempOpenaiMaxTokens === undefined || !isCustomOpenAIModel(tempOpenaiModel)
                        ? settings.openaiMaxTokens
                        : tempOpenaiMaxTokens ?? undefined;
            } else if (provider === "gemini") {
                updateData.geminiApiKey = tempGeminiApiKey ?? settings.geminiApiKey;
                updateData.geminiModel = tempGeminiModel ?? "gemini-embedding-001";
            }

            await settingsService.update(updateData);
            logRejection(plugin.changeModel(modelId), "change model");
            onComplete();
        },
        Function.prototype as () => void
    ).open();
}
