const DEFAULT_OPENAI_MODEL = "text-embedding-3-small";

/** OpenAI embedding models offered by name in the settings. */
export const OPENAI_MODELS = [
    { id: DEFAULT_OPENAI_MODEL, name: "text-embedding-3-small (Recommended)" },
    { id: "text-embedding-3-large", name: "text-embedding-3-large" },
    { id: "text-embedding-ada-002", name: "text-embedding-ada-002 (Legacy)" },
];

/**
 * Whether the model is outside the list, at any server URL. The settings show
 * "Custom model ID" and "Max tokens" only then, so the saved token limit counts
 * only then too. No model means the default one; an emptied custom ID is still
 * custom, as the settings show it.
 */
export function isCustomOpenAIModel(model: string | undefined): boolean {
    return !OPENAI_MODELS.some((m) => m.id === (model ?? DEFAULT_OPENAI_MODEL));
}
