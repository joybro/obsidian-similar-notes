import { OpenAIClient } from "@/adapter/openai";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { DEFAULT_OPENAI_URL } from "@/domain/service/missingApiKey";
import { isCustomOpenAIModel, OPENAI_MODELS } from "@/domain/service/openaiModels";
import { Notice } from "obsidian";
import type { SettingRow } from "./settingDefinitions";
import { testFailureNoticeText } from "./testFailureNotice";

export type { SettingBuilder } from "./settingDefinitions";

interface OpenAISettingsSectionProps {
    settings: SimilarNotesSettings;
    tempOpenaiUrl: string | undefined;
    tempOpenaiApiKey: string | undefined;
    tempOpenaiModel: string | undefined;
    tempOpenaiMaxTokens: number | null | undefined;
    onOpenaiUrlChange: (value: string) => void;
    onOpenaiApiKeyChange: (value: string) => void;
    onOpenaiModelChange: (value: string) => void;
    onOpenaiMaxTokensChange: (value: number | null | undefined) => void;
    onRender: () => void;
    // Getter functions to get latest temp values (to avoid closure issues)
    getTempValues?: () => { url?: string; apiKey?: string; model?: string };
    /** The saved key is held back: the URL points to another server. */
    isKeyWithheld?: () => boolean;
}

const KEY_DESC = "Your OpenAI API key (required for OpenAI, optional for local servers)";
const WITHHELD_KEY_DESC =
    "Your saved key belongs to another server, so it is not sent to this one, and applying removes it. Enter a key if this server needs one.";

export function getOpenAISettingBuilders(props: OpenAISettingsSectionProps): SettingRow[] {
    const {
        settings,
        tempOpenaiUrl,
        tempOpenaiApiKey,
        tempOpenaiModel,
        tempOpenaiMaxTokens,
        onOpenaiModelChange,
        onOpenaiMaxTokensChange,
        onRender,
        getTempValues,
    } = props;

    const openaiUrl = tempOpenaiUrl ?? settings.openaiUrl ?? DEFAULT_OPENAI_URL;
    const openaiApiKey = tempOpenaiApiKey ?? settings.openaiApiKey ?? "";
    const openaiModel = tempOpenaiModel ?? settings.openaiModel ?? "text-embedding-3-small";
    const isCustomModel = isCustomOpenAIModel(openaiModel);

    const builders: SettingRow[] = [
        ...openaiServerRows(props, openaiUrl, openaiApiKey),
        // Model dropdown
        { name: "Model", render: (setting) => {
            setting
                .setName("Model")
                .setDesc("Select an embedding model")
                .addDropdown((dropdown) => {
                    // Add predefined models
                    OPENAI_MODELS.forEach((model) => {
                        dropdown.addOption(model.id, model.name);
                    });
                    // Add custom option
                    dropdown.addOption("custom", "Custom model...");

                    // Set current value
                    dropdown.setValue(isCustomModel ? "custom" : openaiModel);

                    dropdown.onChange((value) => {
                        if (value === "custom") {
                            // Set to "custom" to trigger custom input display
                            onOpenaiModelChange("custom");
                        } else {
                            onOpenaiModelChange(value);
                        }
                        onRender();
                    });
                });
        } },
    ];

    // Show custom model input if custom is selected
    if (isCustomModel) {
        builders.push(
            ...openaiCustomModelRows(
                openaiModel,
                tempOpenaiMaxTokens === undefined ? settings.openaiMaxTokens : tempOpenaiMaxTokens,
                onOpenaiModelChange,
                onOpenaiMaxTokensChange
            )
        );
    }

    builders.push(openaiTestConnectionRow(settings, getTempValues));

    return builders;
}

// Server URL and API key. The key row follows the URL as it is typed: a saved
// key is held back from another server (openaiKeyScope).
function openaiServerRows(
    { settings, onOpenaiUrlChange, onOpenaiApiKeyChange, isKeyWithheld }: OpenAISettingsSectionProps,
    openaiUrl: string,
    openaiApiKey: string
): SettingRow[] {
    let showKey = () => {};

    return [
        // Server URL
        { name: "Server URL", render: (setting) => {
            setting
                .setName("Server URL")
                .setDesc("URL of your OpenAI-compatible server (default: https://api.openai.com/v1)")
                .addText((text) => {
                    text.setPlaceholder(DEFAULT_OPENAI_URL)
                        .setValue(openaiUrl)
                        .onChange((value) => {
                            onOpenaiUrlChange(value);
                            showKey();
                        });
                });
        } },
        // API Key
        { name: "API key", render: (setting) => {
            setting
                .setName("API key")
                .setDesc(isKeyWithheld?.() ? WITHHELD_KEY_DESC : KEY_DESC)
                .addText((text) => {
                    let withheld = isKeyWithheld?.() ?? false;
                    text.setPlaceholder("sk-...")
                        .setValue(openaiApiKey)
                        .onChange((value) => {
                            onOpenaiApiKeyChange(value);
                            // From here on the field holds the user's own text.
                            withheld = false;
                            setting.setDesc(KEY_DESC);
                        });
                    // Make it a password field
                    text.inputEl.type = "password";
                    showKey = () => {
                        const now = isKeyWithheld?.() ?? false;
                        if (now === withheld) return;
                        withheld = now;
                        text.setValue(now ? "" : settings.openaiApiKey ?? "");
                        setting.setDesc(now ? WITHHELD_KEY_DESC : KEY_DESC);
                    };
                });
        } },
    ];
}

// Custom model ID and its max tokens, shown only for a model outside the list.
function openaiCustomModelRows(
    openaiModel: string,
    openaiMaxTokens: number | null | undefined,
    onOpenaiModelChange: (value: string) => void,
    onOpenaiMaxTokensChange: OpenAISettingsSectionProps["onOpenaiMaxTokensChange"]
): SettingRow[] {
    const rows: SettingRow[] = [];
    rows.push({ name: "Custom model ID", render: (setting) => {
        setting
            .setName("Custom model ID")
            .setDesc("Enter the model ID for your OpenAI-compatible server")
            .addText((text) => {
                text.setPlaceholder("model-name")
                    .setValue(openaiModel)
                    .onChange((value) => {
                        onOpenaiModelChange(value);
                    });
            });
    } });

    // Max tokens input for custom models
    rows.push({ name: "Max tokens", render: (setting) => {
        setting
            .setName("Max tokens")
            .setDesc("Maximum input tokens this model accepts. Note chunks and search text are kept within this limit.")
            .addText((text) => {
                text.setPlaceholder("8191")
                    .setValue(openaiMaxTokens?.toString() ?? "")
                    .onChange((value) => {
                        if (value.trim() === "") {
                            onOpenaiMaxTokensChange(null);
                            return;
                        }
                        const parsed = parseInt(value, 10);
                        // Below 1 is no usable limit: keep the saved value, as for text.
                        onOpenaiMaxTokensChange(isNaN(parsed) || parsed < 1 ? undefined : parsed);
                    });
            });
    } });
    return rows;
}

// Test connection: reads the latest unsaved values through the getter.
function openaiTestConnectionRow(
    settings: SimilarNotesSettings,
    getTempValues: OpenAISettingsSectionProps["getTempValues"]
): SettingRow {
    return { name: "Test connection", render: (setting) => {
        setting
            .setName("Test connection")
            .setDesc("Test the connection to the server and model")
            .addButton((button) => {
                button.setButtonText("Test").onClick(async () => {
                    // Use getter function to get latest temp values (avoids closure issues)
                    const tempValues = getTempValues?.() ?? {};
                    // A cleared URL means the default, as it does after Apply
                    const url = (tempValues.url ?? settings.openaiUrl) || DEFAULT_OPENAI_URL;
                    const apiKey = tempValues.apiKey ?? settings.openaiApiKey;
                    const model = tempValues.model ?? settings.openaiModel ?? "text-embedding-3-small";

                    if (!model) {
                        new Notice("Please select or enter a model first");
                        return;
                    }

                    // Stays up until the answer comes (duration 0), then gives way to it.
                    const progress = new Notice(`Testing connection to ${url} with model ${model}...`, 0);

                    try {
                        const client = new OpenAIClient(url, apiKey || undefined);
                        // Not client.testConnection: it answers false for every
                        // failure, and the notice has to say which one happened.
                        await client.embedText(model, "test");
                        progress.hide();
                        new Notice("Connection successful! Model is ready for embeddings.");
                    } catch (error) {
                        progress.hide();
                        new Notice(testFailureNoticeText(error));
                    }
                });
            });
    } };
}
