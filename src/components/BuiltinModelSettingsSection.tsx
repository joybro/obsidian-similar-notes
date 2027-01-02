import type { SimilarNotesSettings } from "@/application/SettingsService";
import type { ButtonComponent, Setting } from "obsidian";
import type { SettingRow } from "./settingDefinitions";

export interface BuiltinModelSettingsSectionProps {
    settings: SimilarNotesSettings;
    tempModelId: string | undefined;
    tempUseGPU: boolean | undefined;
    onModelIdChange: (value: string) => void;
    onUseGPUChange: (value: boolean) => void;
    onRender: () => void;
    updateApplyButtonState: () => void;
    // True on the Obsidian mobile app. Built-in models run fully on-device and
    // can exhaust a phone's memory budget, crashing the whole app, so we warn
    // (rather than block — a capable tablet should still be able to opt in).
    isMobile: boolean;
}

export function getBuiltinModelSettingBuilders(
    props: BuiltinModelSettingsSectionProps
): SettingRow[] {
    const {
        settings,
        tempModelId,
        tempUseGPU,
        onModelIdChange,
        onUseGPUChange,
        onRender,
        updateApplyButtonState,
        isMobile,
    } = props;

    const previousMultilingualModel = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2";

    return [
        // Mobile warning: built-in models run on-device and can crash low-memory
        // phones. Shown above the model options so it's seen before "Load & Apply".
        ...(isMobile
            ? [
                { name: "⚠️ Built-in models on mobile", render: (setting: Setting) => {
                    setting
                        .setName("⚠️ Built-in models on mobile")
                        .setDesc(
                            "Built-in models process your notes on-device (the model itself is downloaded once from Hugging Face) and need a lot of memory. On low-memory phones this can crash Obsidian. For mobile, a cloud provider (OpenAI or Gemini) is recommended."
                        )
                        .setClass("similar-notes-mobile-warning");
                } },
            ]
            : []),
        // Recommended models dropdown
        { name: "Recommended models", render: (setting) => {
            setting
                .setName("Recommended models")
                .setDesc("Choose Multilingual if your notes are not in English. It is a larger download (470 MB instead of 90 MB).")
                .addDropdown((dropdown) => {
                    dropdown
                        .addOption("sentence-transformers/all-MiniLM-L6-v2", "all-MiniLM-L6-v2 (English)")
                        .addOption("Xenova/multilingual-e5-small", "multilingual-e5-small (Multilingual)");
                    if (settings.modelId === previousMultilingualModel) {
                        dropdown.addOption(previousMultilingualModel, "paraphrase-multilingual-MiniLM-L12-v2");
                    }
                    dropdown.setValue(tempModelId || settings.modelId);
                    dropdown.onChange((value) => {
                        onModelIdChange(value);
                        onRender(); // Redraw to update Apply button state
                    });
                });
        } },
        // Custom model input
        { name: "Custom model", render: (setting) => {
            setting
                .setName("Custom model")
                .setDesc(
                    "Enter a custom model ID from Hugging Face. The repo must include ONNX weights — most sentence-transformer repos only ship PyTorch / safetensors. Try the `onnx-community/...` mirror if a model fails to load."
                )
                .addText((text) => {
                    text.setValue(tempModelId || "").onChange((value) => {
                        onModelIdChange(value);
                        // Don't redraw for text input to avoid losing focus
                        updateApplyButtonState();
                    });
                });
        } },
        // GPU acceleration toggle
        { name: "Use GPU acceleration", render: (setting) => {
            setting
                .setName("Use GPU acceleration")
                .setDesc(
                    "If enabled, WebGPU will be used for model inference. Disable if you experience issues with GPU acceleration."
                )
                .addToggle((toggle) => {
                    toggle
                        .setValue(tempUseGPU ?? settings.useGPU)
                        .onChange((value) => {
                            onUseGPUChange(value);
                            // Delay redraw to allow toggle animation to complete
                            window.setTimeout(() => {
                                onRender(); // Redraw to update Apply button state
                            }, 150);
                        });
                });
        } },
    ];
}

interface ApplyButtonProps {
    /** Initial state only: the caller refreshes the button and the description as fields change. */
    hasChanges: boolean;
    tempModelProvider: "builtin" | "ollama" | "openai" | "gemini" | undefined;
    /** Called on every click; the caller checks for changes at click time. */
    onApply: () => Promise<void>;
    onButtonCreated: (button: ButtonComponent, setting: Setting) => void;
}

export function applyButtonDescription(hasChanges: boolean): string {
    return hasChanges
        ? "Apply the selected model configuration. This will rebuild the similarity index."
        : "No changes to apply. Modify settings above to enable this button.";
}

export function getApplyButtonBuilder(props: ApplyButtonProps): SettingRow {
    const {
        hasChanges,
        tempModelProvider,
        onApply,
        onButtonCreated,
    } = props;

    const buttonText =
        tempModelProvider === "builtin" ? "Load & Apply" : "Apply Changes";
    const buttonDesc = applyButtonDescription(hasChanges);

    return { name: "Apply model changes", render: (setting) => {
        setting
            .setName("Apply model changes")
            .setDesc(buttonDesc)
            .addButton((button) => {
                onButtonCreated(button, setting); // Store references for updates
                // No hasChanges check here: that value is from the last render, and
                // typing into a field enables the button without a re-render.
                button
                    .setButtonText(buttonText)
                    .setDisabled(!hasChanges)
                    .onClick(onApply);

                if (hasChanges) {
                    button.setCta();
                }
            });
    } };
}
