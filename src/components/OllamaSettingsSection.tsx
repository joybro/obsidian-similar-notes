import { OllamaClient, type OllamaModelWithEmbeddingInfo } from "@/adapter/ollama";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { Notice } from "obsidian";
import type { DropdownComponent } from "obsidian";
import type { SettingRow } from "./settingDefinitions";
import { testFailureNoticeText } from "./testFailureNotice";
import { ProviderRequestTimeoutError } from "@/utils/requestWithTimeout";

interface OllamaSettingsSectionProps {
    settings: SimilarNotesSettings;
    tempOllamaUrl: string | undefined;
    tempOllamaModel: string | undefined;
    onOllamaUrlChange: (value: string) => void;
    onOllamaModelChange: (value: string) => void;
    updateApplyButtonState: () => void;
    onDropdownCreated: (dropdown: DropdownComponent) => void;
}

export interface OllamaSettingsResult {
    builders: SettingRow[];
    fetchModels: () => Promise<void>;
}

export function getOllamaSettingBuilders(props: OllamaSettingsSectionProps): OllamaSettingsResult {
    const {
        settings,
        tempOllamaUrl,
        tempOllamaModel,
        onOllamaUrlChange,
        onOllamaModelChange,
        updateApplyButtonState,
        onDropdownCreated,
    } = props;

    const ollamaUrl = resolveOllamaUrl(tempOllamaUrl, settings);
    const ollamaClient = new OllamaClient(ollamaUrl);

    // The URL and model inputs do not re-render the section on change (see
    // their onChange handlers), so the render-time props go stale. Track the
    // values currently in the form for Refresh and Test.
    let currentUrl = ollamaUrl;
    let currentModel = tempOllamaModel;

    let dropdownComponent: DropdownComponent | null = null;
    let latestFetch = 0;

    // Function to fetch Ollama models
    const fetchOllamaModels = async () => {
        const fetchId = ++latestFetch;
        const { models, error } = await loadOllamaModels(ollamaClient);
        // A slower earlier request (often to the previous URL) must not
        // replace the list of a later Refresh.
        if (fetchId !== latestFetch) return;

        // Update dropdown if it exists
        if (dropdownComponent) {
            fillOllamaModelDropdown(
                dropdownComponent,
                models,
                error,
                currentModel
            );
        }
    };

    const builders: SettingRow[] = [
        // Server URL
        { name: "Server URL", render: (setting) => {
            setting
                .setName("Server URL")
                .setDesc("URL of your Ollama server (default: http://localhost:11434)")
                .addText((text) => {
                    text.setPlaceholder("http://localhost:11434")
                        .setValue(ollamaUrl)
                        .onChange((value) => {
                            onOllamaUrlChange(value);
                            // Update the client URL for later "Refresh"/"Test"
                            // actions. Do NOT re-render the section here: doing so
                            // rebuilds this very input element and steals focus
                            // after every keystroke (issue #43). Only the apply
                            // button state needs to react to the change.
                            currentUrl = resolveOllamaUrl(value, settings);
                            ollamaClient.setBaseUrl(currentUrl);
                            updateApplyButtonState();
                        });
                });
        } },
        ollamaModelRow(
            tempOllamaModel,
            (dropdown) => {
                dropdownComponent = dropdown;
                onDropdownCreated(dropdown);
            },
            (value) => {
                currentModel = value;
                onOllamaModelChange(value);
                // Update only the apply button; a full re-render would
                // re-fetch the model list and reset the dropdown.
                updateApplyButtonState();
            },
            fetchOllamaModels
        ),
        // Test connection
        { name: "Test connection", render: (setting) => {
            setting
                .setName("Test connection")
                .setDesc("Test the connection to Ollama server and selected model")
                .addButton((button) => {
                    button.setButtonText("Test").onClick(async () => {
                        await testOllamaConnection(
                            ollamaClient,
                            currentUrl,
                            currentModel
                        );
                    });
                });
        } },
    ];

    return {
        builders,
        fetchModels: fetchOllamaModels,
    };
}

// A cleared field means the default server, as it does after Apply: only an
// untouched (undefined) one falls back to the saved URL.
function resolveOllamaUrl(value: string | undefined, settings: SimilarNotesSettings): string {
    return (value ?? settings.ollamaUrl) || "http://localhost:11434";
}

async function loadOllamaModels(
    client: OllamaClient
): Promise<{ models: OllamaModelWithEmbeddingInfo[]; error: string | null }> {
    try {
        return { models: await client.getModelsWithEmbeddingInfo(), error: null };
    } catch (error) {
        return {
            models: [],
            error: error instanceof Error ? error.message : "Failed to fetch models",
        };
    }
}

// Rebuilds the model dropdown: an error or empty line, or every model with
// non-embedding models listed but disabled.
function fillOllamaModelDropdown(
    dropdown: DropdownComponent,
    ollamaModels: OllamaModelWithEmbeddingInfo[],
    modelLoadError: string | null,
    currentModel: string | undefined
): void {
    dropdown.selectEl.empty();

    if (modelLoadError) {
        dropdown.addOption("", `Error: ${modelLoadError}`);
        return;
    }
    if (ollamaModels.length === 0) {
        dropdown.addOption("", "No models found");
        showCurrentModel(dropdown, ollamaModels, currentModel);
        return;
    }

    dropdown.addOption("", "Select a model");
    ollamaModels.forEach((model) => {
        const displayText = model.isEmbeddingModel
            ? model.name
            : `${model.name} (not embed)`;
        dropdown.addOption(model.name, displayText);
    });

    // Disable non-embedding model options via DOM
    const options = dropdown.selectEl.querySelectorAll("option");
    ollamaModels.forEach((model, index) => {
        const optionEl = options[index + 1]; // +1: skip "Select a model"
        if (optionEl && !model.isEmbeddingModel) {
            optionEl.disabled = true;
        }
    });

    showCurrentModel(dropdown, ollamaModels, currentModel);
}

// Apply and Test use the current model even when this server does not list
// it (or lists nothing): show it selected, instead of letting the select fall
// back to its first line.
function showCurrentModel(
    dropdown: DropdownComponent,
    ollamaModels: OllamaModelWithEmbeddingInfo[],
    currentModel: string | undefined
): void {
    if (!currentModel) return;
    if (!ollamaModels.some((m) => m.name === currentModel)) {
        dropdown.addOption(currentModel, `${currentModel} (not found)`);
    }
    dropdown.setValue(currentModel);
}

async function testOllamaConnection(
    client: OllamaClient,
    url: string,
    model: string | undefined
): Promise<void> {
    if (!model) {
        new Notice("Please select a model first");
        return;
    }

    // Stays up until the answer comes (duration 0), then gives way to it:
    // one press, one answer.
    const progress = new Notice(`Testing connection to ${url} with model ${model}...`, 0);

    try {
        // The error says which failure it was, and the notice repeats it.
        await client.generateEmbedding(model, "test");
        progress.hide();
        new Notice("Connection successful! Model is ready for embeddings.");
    } catch (error) {
        progress.hide();
        new Notice(describeOllamaTestFailure(error, url, model));
    }
}

// One thing that happened and one thing to do next. OllamaClient throws
// "Failed to generate embedding: HTTP <status>. <body>" when the server
// answered with an error, and "Invalid embedding response from Ollama" when
// the answer held no embedding. A timeout means the server may have been
// reached but never answered; anything else means none was reached
// (connection refused, DNS).
function describeOllamaTestFailure(error: unknown, url: string, model: string): string {
    const message = error instanceof Error ? error.message : String(error);
    const answered = /^Failed to generate embedding: (HTTP (\d{3})\. ([\s\S]*))$/.exec(message);
    if (answered) {
        const [, statusAndBody, status, body] = answered;
        const serverError = readOllamaError(body);
        // Ollama: {"error":"model 'x' not found"}. A 404 without that body
        // is a wrong address, not a missing model.
        if (status === "404" && serverError !== null && /\bmodel\b.*\bnot found/i.test(serverError)) {
            return `The Ollama server doesn't have the model ${model}. Pull it with "ollama pull ${model}" or pick another model.`;
        }
        return `Test failed. The server said: ${serverError ?? statusAndBody}`;
    }
    if (message.startsWith("Invalid embedding response")) {
        return `Test failed. ${message}`;
    }
    if (error instanceof ProviderRequestTimeoutError) {
        return testFailureNoticeText(error);
    }
    return `Couldn't reach the Ollama server at ${url}. Check the server URL and that Ollama is running.`;
}

/** The `error` text of an Ollama JSON error body, or null when it is not one. */
function readOllamaError(body: string): string | null {
    try {
        const parsed: unknown = JSON.parse(body);
        if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
            const text: unknown = parsed.error;
            return typeof text === "string" && text !== "" ? text : null;
        }
    } catch {
        // Not JSON: the caller shows the status and raw body.
    }
    return null;
}

// Model dropdown with a Refresh button. The list fills in later
// (fillOllamaModelDropdown), so it starts with a loading line.
function ollamaModelRow(
    initialModel: string | undefined,
    onCreated: (dropdown: DropdownComponent) => void,
    onChange: (value: string) => void,
    onRefresh: () => Promise<void>
): SettingRow {
    return { name: "Model", render: (setting) => {
        setting
            .setName("Model")
            .setDesc("Select an Ollama model for embeddings")
            .addDropdown((dropdown) => {
                onCreated(dropdown);
                dropdown.addOption("", "Loading models...");
                dropdown.setValue(initialModel || "");
                dropdown.onChange(onChange);
            })
            .addButton((button) => {
                button
                    .setButtonText("Refresh")
                    .setTooltip("Refresh model list")
                    .onClick(async () => {
                        await onRefresh();
                    });
            });
    } };
}
