import { describe, it, expect, vi } from "vitest";
import { getOllamaSettingBuilders } from "../OllamaSettingsSection";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import { OllamaClient } from "@/adapter/ollama";
import { ProviderRequestTimeoutError } from "@/utils/requestWithTimeout";

const notices = vi.hoisted(() => [] as string[]);
const hidden = vi.hoisted(() => [] as string[]);
// The duration each notice was given, in step with `notices` (undefined: the
// default, which takes the notice down after a few seconds).
const durations = vi.hoisted(() => [] as Array<number | undefined>);
vi.mock("obsidian", async (importOriginal) => {
    const actual = await importOriginal<typeof import("obsidian")>();
    class Notice {
        constructor(private message: string, duration?: number) {
            notices.push(message);
            durations.push(duration);
        }
        hide() {
            hidden.push(this.message);
        }
    }
    return { ...actual, Notice };
});

// A fake Setting that captures the onChange handler registered on its text input.
function makeFakeSetting() {
    let textOnChange: ((value: string) => void) | undefined;

    const setting = {
        setName: () => setting,
        setDesc: () => setting,
        addText: (cb: (text: unknown) => void) => {
            const text = {
                setPlaceholder: () => text,
                setValue: () => text,
                onChange: (fn: (value: string) => void) => {
                    textOnChange = fn;
                    return text;
                },
            };
            cb(text);
            return setting;
        },
    };

    return { setting, getTextOnChange: () => textOnChange };
}

function buildUrlOnChange(overrides: {
    onOllamaUrlChange?: ReturnType<typeof vi.fn>;
    updateApplyButtonState?: ReturnType<typeof vi.fn>;
    onRender?: ReturnType<typeof vi.fn>;
}) {
    const props = {
        settings: { ollamaUrl: "http://localhost:11434" } as SimilarNotesSettings,
        tempOllamaUrl: undefined,
        tempOllamaModel: undefined,
        onOllamaUrlChange: overrides.onOllamaUrlChange ?? vi.fn(),
        onOllamaModelChange: vi.fn(),
        updateApplyButtonState: overrides.updateApplyButtonState ?? vi.fn(),
        onDropdownCreated: vi.fn(),
        // onRender is passed only so the test can assert it is NOT invoked on a
        // keystroke. It is no longer part of the props contract after the fix.
        onRender: overrides.onRender ?? vi.fn(),
    };

    const result = getOllamaSettingBuilders(
        props
    );
    const { setting, getTextOnChange } = makeFakeSetting();
    // builders[0] is the "Server URL" setting.
    result.builders[0].render(setting as never, undefined as never);

    const onChange = getTextOnChange();
    expect(onChange).toBeDefined();
    return onChange as (value: string) => void;
}

describe("Ollama URL input (issue #43 — can only edit URL one character at a time)", () => {
    it("does NOT trigger a full section re-render while typing", () => {
        const onRender = vi.fn();
        const onChange = buildUrlOnChange({ onRender });

        onChange("h");

        // Re-rendering the whole section is what rebuilt the input element and
        // stole focus after each keystroke. It must not happen on typing.
        expect(onRender).not.toHaveBeenCalled();
    });

    it("updates temp URL state and refreshes the apply button on each keystroke", () => {
        const onOllamaUrlChange = vi.fn();
        const updateApplyButtonState = vi.fn();
        const onChange = buildUrlOnChange({ onOllamaUrlChange, updateApplyButtonState });

        onChange("http://localhost:1143");

        expect(onOllamaUrlChange).toHaveBeenCalledWith("http://localhost:1143");
        expect(updateApplyButtonState).toHaveBeenCalled();
    });
});

// A fake Setting that captures every handler the three Ollama rows register.
function makeFullFakeSetting() {
    const handlers: {
        text?: (value: string) => void;
        dropdown?: (value: string) => void;
        clicks: Array<() => Promise<void> | void>;
    } = { clicks: [] };
    const setting = {
        setName: () => setting,
        setDesc: () => setting,
        addText: (cb: (text: unknown) => void) => {
            const text = {
                setPlaceholder: () => text,
                setValue: () => text,
                onChange: (fn: (value: string) => void) => {
                    handlers.text = fn;
                    return text;
                },
            };
            cb(text);
            return setting;
        },
        addDropdown: (cb: (dropdown: unknown) => void) => {
            const dropdown = {
                addOption: () => dropdown,
                setValue: () => dropdown,
                onChange: (fn: (value: string) => void) => {
                    handlers.dropdown = fn;
                    return dropdown;
                },
            };
            cb(dropdown);
            return setting;
        },
        addButton: (cb: (button: unknown) => void) => {
            const button = {
                setButtonText: () => button,
                setTooltip: () => button,
                onClick: (fn: () => Promise<void> | void) => {
                    handlers.clicks.push(fn);
                    return button;
                },
            };
            cb(button);
            return setting;
        },
    };
    return { setting, handlers };
}

describe("Ollama Test connection uses the values currently in the form", () => {
    function build(tempOllamaModel: string | undefined) {
        const result = getOllamaSettingBuilders({
            settings: { ollamaUrl: "http://localhost:11434" } as SimilarNotesSettings,
            tempOllamaUrl: undefined,
            tempOllamaModel,
            onOllamaUrlChange: vi.fn(),
            onOllamaModelChange: vi.fn(),
            updateApplyButtonState: vi.fn(),
            onDropdownCreated: vi.fn(),
        });
        const { setting, handlers } = makeFullFakeSetting();
        result.builders.forEach((row) => row.render(setting as never, undefined as never));
        // Clicks: [Refresh, Test]
        return handlers;
    }

    it("tests the model picked in the dropdown after the section was rendered", async () => {
        notices.length = 0;
        const testModel = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockResolvedValue([0.1]);
        const handlers = build(undefined);

        handlers.dropdown?.("nomic-embed-text");
        await handlers.clicks[1]();

        expect(notices).not.toContain("Please select a model first");
        expect(testModel).toHaveBeenCalledWith("nomic-embed-text", "test");
        testModel.mockRestore();
    });

    it("tests the newly picked model, not the one shown at render", async () => {
        notices.length = 0;
        const testModel = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockResolvedValue([0.1]);
        const handlers = build("old-model");

        handlers.dropdown?.("new-model");
        await handlers.clicks[1]();

        expect(testModel).toHaveBeenCalledWith("new-model", "test");
        testModel.mockRestore();
    });

    it("names the URL typed after the section was rendered", async () => {
        notices.length = 0;
        const testModel = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockResolvedValue([0.1]);
        const handlers = build("nomic-embed-text");

        handlers.text?.("http://192.168.0.5:11434");
        await handlers.clicks[1]();

        expect(notices[0]).toContain("http://192.168.0.5:11434");
        testModel.mockRestore();
    });

    it("keeps the progress notice up until the answer, then takes it down", async () => {
        notices.length = 0;
        durations.length = 0;
        hidden.length = 0;
        const testModel = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockResolvedValue([0.1]);
        const handlers = build("nomic-embed-text");

        await handlers.clicks[1]();

        expect(notices.at(-1)).toBe("Connection successful! Model is ready for embeddings.");
        // Duration 0: a slow server's answer never comes after the notice left.
        expect(durations[0]).toBe(0);
        expect(hidden).toEqual([notices[0]]);
        testModel.mockRestore();
    });
});

describe("Ollama Test connection says what failed", () => {
    async function noticeAfterFailure(error: Error): Promise<string> {
        notices.length = 0;
        durations.length = 0;
        const spy = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockRejectedValue(error);
        const result = getOllamaSettingBuilders({
            settings: { ollamaUrl: "http://localhost:11434" } as SimilarNotesSettings,
            tempOllamaUrl: undefined,
            tempOllamaModel: "bge-m3",
            onOllamaUrlChange: vi.fn(),
            onOllamaModelChange: vi.fn(),
            updateApplyButtonState: vi.fn(),
            onDropdownCreated: vi.fn(),
        });
        const { setting, handlers } = makeFullFakeSetting();
        result.builders.forEach((row) => row.render(setting as never, undefined as never));
        hidden.length = 0;
        await handlers.clicks[1]();
        spy.mockRestore();
        expect(notices).toHaveLength(2);
        // One press, one answer: the progress notice is taken down.
        expect(hidden).toEqual([notices[0]]);
        expect(durations[0]).toBe(0);
        return notices[1];
    }

    it("names the missing model when the server answers but does not have it", async () => {
        // The body Ollama 0.40 sends for an unknown model on /api/embed.
        const notice = await noticeAfterFailure(
            new Error(
                `Failed to generate embedding: HTTP 404. {"error":"model 'bge-m3' not found"}`
            )
        );

        expect(notice).toBe(
            "The Ollama server doesn't have the model bge-m3. Pull it with \"ollama pull bge-m3\" or pick another model."
        );
    });

    it("says the server did not answer when the request itself failed", async () => {
        const notice = await noticeAfterFailure(new Error("net::ERR_CONNECTION_REFUSED"));

        expect(notice).toBe(
            "Couldn't reach the Ollama server at http://localhost:11434. Check the server URL and that Ollama is running."
        );
    });

    it("does not call a server that never answered an unreachable one", async () => {
        const notice = await noticeAfterFailure(
            new ProviderRequestTimeoutError("http://localhost:11434/api/embed", 60000)
        );

        expect(notice).toBe(
            "Test failed: the model server didn't answer in time. Wait a moment and try again."
        );
    });

    it("shows the server's own error text for any other answer", async () => {
        const notice = await noticeAfterFailure(
            new Error(
                `Failed to generate embedding: HTTP 400. {"error":"this model does not support embeddings"}`
            )
        );

        expect(notice).toBe("Test failed. The server said: this model does not support embeddings");
    });

    it("keeps a non-JSON error body readable", async () => {
        const notice = await noticeAfterFailure(
            new Error("Failed to generate embedding: HTTP 502. Bad Gateway")
        );

        expect(notice).toBe("Test failed. The server said: HTTP 502. Bad Gateway");
    });

    it("does not call a 404 from a wrong address a missing model", async () => {
        const notice = await noticeAfterFailure(
            new Error("Failed to generate embedding: HTTP 404. 404 page not found")
        );

        expect(notice).toBe("Test failed. The server said: HTTP 404. 404 page not found");
    });

    it("reports an answer without embeddings as it is", async () => {
        const notice = await noticeAfterFailure(
            new Error("Invalid embedding response from Ollama")
        );

        expect(notice).toBe("Test failed. Invalid embedding response from Ollama");
    });
});

describe("Ollama server URL cleared in the form", () => {
    it("tests the default URL that Apply will use, not the saved one", async () => {
        notices.length = 0;
        const urls: string[] = [];
        const testModel = vi
            .spyOn(OllamaClient.prototype, "generateEmbedding")
            .mockImplementation(async function (this: OllamaClient) {
                urls.push(this.getBaseUrl());
                return [0.1];
            });
        const result = getOllamaSettingBuilders({
            settings: { ollamaUrl: "http://192.168.0.5:11434" } as SimilarNotesSettings,
            tempOllamaUrl: undefined,
            tempOllamaModel: "bge-m3",
            onOllamaUrlChange: vi.fn(),
            onOllamaModelChange: vi.fn(),
            updateApplyButtonState: vi.fn(),
            onDropdownCreated: vi.fn(),
        });
        const { setting, handlers } = makeFullFakeSetting();
        result.builders.forEach((row) => row.render(setting as never, undefined as never));

        handlers.text?.("");
        await handlers.clicks[1]();

        expect(urls).toEqual(["http://localhost:11434"]);
        testModel.mockRestore();
    });
});

describe("Ollama model list (fetchModels fills the dropdown)", () => {
    function fakeDropdown() {
        const options: { value: string; text: string; disabled: boolean }[] = [];
        const dropdown = {
            value: "",
            selectEl: {
                empty: () => {
                    options.length = 0;
                },
                querySelectorAll: () => options,
            },
            addOption: (value: string, text: string) => {
                options.push({ value, text, disabled: false });
                return dropdown;
            },
            setValue: (value: string) => {
                dropdown.value = value;
                return dropdown;
            },
        };
        return { dropdown, options };
    }

    function buildWith(dropdown: unknown, tempOllamaModel: string | undefined) {
        const result = getOllamaSettingBuilders({
            settings: { ollamaUrl: "http://localhost:11434" } as SimilarNotesSettings,
            tempOllamaUrl: undefined,
            tempOllamaModel,
            onOllamaUrlChange: vi.fn(),
            onOllamaModelChange: vi.fn(),
            updateApplyButtonState: vi.fn(),
            onDropdownCreated: vi.fn(),
        });
        const setting = {
            setName: () => setting,
            setDesc: () => setting,
            addText: () => setting,
            addButton: () => setting,
            addDropdown: (cb: (d: unknown) => void) => {
                cb({ ...(dropdown as object), onChange: () => undefined });
                return setting;
            },
        };
        // builders[1] is the "Model" row; rendering it registers the dropdown.
        result.builders[1].render(setting as never, undefined as never);
        return result;
    }

    it("lists every model, disables non-embedding ones and keeps the current pick", async () => {
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockResolvedValue([
                { name: "nomic-embed-text", isEmbeddingModel: true },
                { name: "llama3", isEmbeddingModel: false },
            ] as never);
        const { dropdown, options } = fakeDropdown();
        const result = buildWith(dropdown, "nomic-embed-text");

        await result.fetchModels();

        expect(options).toEqual([
            { value: "", text: "Select a model", disabled: false },
            { value: "nomic-embed-text", text: "nomic-embed-text", disabled: false },
            { value: "llama3", text: "llama3 (not embed)", disabled: true },
        ]);
        spy.mockRestore();
    });

    it("keeps the latest list when an earlier request answers last", async () => {
        const answers: Array<(names: string[]) => void> = [];
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockImplementation(
                () =>
                    new Promise((resolve) => {
                        answers.push((names) =>
                            resolve(names.map((name) => ({ name, isEmbeddingModel: true })))
                        );
                    })
            );
        const { dropdown, options } = fakeDropdown();
        const result = buildWith(dropdown, undefined);

        const first = result.fetchModels();
        const second = result.fetchModels();
        answers[1](["on-new-server"]);
        await second;
        answers[0](["on-old-server"]);
        await first;

        expect(options.map((o) => o.text)).toEqual(["Select a model", "on-new-server"]);
        spy.mockRestore();
    });

    it("shows the current model even when the server does not list it", async () => {
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockResolvedValue([{ name: "nomic-embed-text", isEmbeddingModel: true }]);
        // A real select: it falls back to its first option when the value is not listed.
        const selectEl = document.createElement("select");
        Object.assign(selectEl, { empty: () => selectEl.replaceChildren() });
        const dropdown = {
            selectEl,
            addOption: (value: string, text: string) => {
                selectEl.add(new Option(text, value));
                return dropdown;
            },
            setValue: (value: string) => {
                selectEl.value = value;
                return dropdown;
            },
        };
        const result = buildWith(dropdown, "bge-m3");

        await result.fetchModels();

        // Apply and Test use bge-m3, so the dropdown must not read "Select a model".
        expect(selectEl.selectedOptions[0].text).toBe("bge-m3 (not found)");
        spy.mockRestore();
    });

    it("shows the current model on a server with no models at all", async () => {
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockResolvedValue([]);
        const { dropdown, options } = fakeDropdown();
        const result = buildWith(dropdown, "bge-m3");

        await result.fetchModels();

        // Apply and Test still use bge-m3, so the dropdown keeps it selected.
        expect(options.map((o) => o.text)).toEqual(["No models found", "bge-m3 (not found)"]);
        expect(dropdown.value).toBe("bge-m3");
        spy.mockRestore();
    });

    it("shows only the empty line when no model is set either", async () => {
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockResolvedValue([]);
        const { dropdown, options } = fakeDropdown();
        const result = buildWith(dropdown, undefined);

        await result.fetchModels();

        expect(options.map((o) => o.text)).toEqual(["No models found"]);
        spy.mockRestore();
    });

    it("shows the load error as the only option", async () => {
        const spy = vi
            .spyOn(OllamaClient.prototype, "getModelsWithEmbeddingInfo")
            .mockRejectedValue(new Error("Cannot connect"));
        const { dropdown, options } = fakeDropdown();
        const result = buildWith(dropdown, undefined);

        await result.fetchModels();

        expect(options.map((o) => o.text)).toEqual(["Error: Cannot connect"]);
        spy.mockRestore();
    });
});
