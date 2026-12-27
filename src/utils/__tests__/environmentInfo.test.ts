import { Platform } from "obsidian";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SimilarNotesSettings } from "@/application/SettingsService";
import {
    collectEnvironmentInfo,
    formatEnvironmentInfoAsMarkdown,
    type EnvironmentInfo,
    type SystemInfo,
} from "../environmentInfo";

function makeInfo(system: SystemInfo): EnvironmentInfo {
    return {
        platform: "Desktop (Linux)",
        obsidianVersion: "1.12.7",
        pluginVersion: "1.6.0",
        modelProvider: "builtin",
        modelId: "Built-in (sentence-transformers/all-MiniLM-L6-v2)",
        serverUrl: null,
        webGPU: false,
        system,
        chunkSettings: {
            includeFrontmatter: false,
            excludeFolderPatterns: [],
            excludeRegexPatternsCount: 0,
        },
    };
}

function makeSettings(overrides: Partial<SimilarNotesSettings>): SimilarNotesSettings {
    return {
        modelProvider: "builtin",
        modelId: "sentence-transformers/all-MiniLM-L6-v2",
        useGPU: false,
        includeFrontmatter: false,
        excludeFolderPatterns: [],
        excludeRegexPatterns: [],
        ...overrides,
    } as SimilarNotesSettings;
}

describe("formatEnvironmentInfoAsMarkdown: system info in bug reports", () => {
    test("renders CPU (with arch) and Memory when available (desktop)", () => {
        const md = formatEnvironmentInfoAsMarkdown(
            makeInfo({ totalMemoryGB: 16, cpuCores: 8, arch: "x64" })
        );
        expect(md).toContain("- **CPU**: 8 cores (x64)");
        expect(md).toContain("- **Memory**: 16 GB");
    });

    test("omits CPU and Memory lines when unavailable (e.g. mobile)", () => {
        const md = formatEnvironmentInfoAsMarkdown(
            makeInfo({ totalMemoryGB: null, cpuCores: null, arch: null })
        );
        expect(md).not.toContain("**CPU**");
        expect(md).not.toContain("**Memory**");
        // Other fields still present.
        expect(md).toContain("- **Platform**: Desktop (Linux)");
        expect(md).toContain("- **Plugin**: v1.6.0");
    });

    test("renders CPU without arch suffix when arch is null", () => {
        const md = formatEnvironmentInfoAsMarkdown(
            makeInfo({ totalMemoryGB: 32, cpuCores: 4, arch: null })
        );
        expect(md).toContain("- **CPU**: 4 cores");
        expect(md).not.toContain("4 cores (");
    });
});

describe("collectEnvironmentInfo: the computer a bug report comes from", () => {
    const electron = { arch: "arm64", getSystemMemoryInfo: () => ({ total: 16 * 1024 ** 2 }) };
    const system = () => collectEnvironmentInfo("1.12.7", "1.6.0", makeSettings({})).system;

    afterEach(() => {
        vi.unstubAllGlobals();
        Platform.isDesktopApp = true;
    });

    test("desktop: memory, logical CPUs and architecture from Electron's process", () => {
        vi.stubGlobal("process", electron);
        vi.stubGlobal("navigator", { hardwareConcurrency: 10 });
        expect(system()).toEqual({ totalMemoryGB: 16, cpuCores: 10, arch: "arm64" });
    });

    test("without Electron's memory call, only the memory is unknown", () => {
        vi.stubGlobal("process", { arch: "x64" });
        vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
        expect(system()).toEqual({ totalMemoryGB: null, cpuCores: 4, arch: "x64" });
    });

    test("a failing read leaves all three out of the report", () => {
        vi.stubGlobal("process", {
            arch: "x64",
            getSystemMemoryInfo: () => {
                throw new Error("not available");
            },
        });
        expect(system()).toEqual({ totalMemoryGB: null, cpuCores: null, arch: null });
    });

    test("phones and tablets: nothing is read", () => {
        Platform.isDesktopApp = false;
        vi.stubGlobal("process", electron);
        expect(system()).toEqual({ totalMemoryGB: null, cpuCores: null, arch: null });
    });
});

describe("collectEnvironmentInfo: model line reflects the active provider (bug: OpenAI/Gemini reported as Built-in)", () => {
    test("builtin provider reports Built-in with the builtin model ID", () => {
        const info = collectEnvironmentInfo("1.12.7", "1.6.0", makeSettings({}));
        expect(info.modelId).toBe("Built-in (sentence-transformers/all-MiniLM-L6-v2)");
        expect(info.serverUrl).toBeNull();
    });

    test("openai provider reports OpenAI model, not the stale builtin model", () => {
        const info = collectEnvironmentInfo(
            "1.12.7",
            "1.6.0",
            makeSettings({
                modelProvider: "openai",
                openaiModel: "perplexity/pplx-embed-v1-0.6b",
                openaiUrl: "https://openrouter.ai/api/v1",
            })
        );
        expect(info.modelId).toBe("OpenAI (perplexity/pplx-embed-v1-0.6b)");
        expect(info.serverUrl).toBe("https://openrouter.ai/api/v1");
    });

    test("ollama provider reports Ollama model and server URL", () => {
        const info = collectEnvironmentInfo(
            "1.12.7",
            "1.6.0",
            makeSettings({
                modelProvider: "ollama",
                ollamaModel: "nomic-embed-text",
                ollamaUrl: "http://192.168.1.10:11434",
            })
        );
        expect(info.modelId).toBe("Ollama (nomic-embed-text)");
        expect(info.serverUrl).toBe("http://192.168.1.10:11434");
    });

    test("gemini provider reports Gemini model without a server URL", () => {
        const info = collectEnvironmentInfo(
            "1.12.7",
            "1.6.0",
            makeSettings({ modelProvider: "gemini", geminiModel: "gemini-embedding-001" })
        );
        expect(info.modelId).toBe("Gemini (gemini-embedding-001)");
        expect(info.serverUrl).toBeNull();
    });

    test("non-builtin provider without a configured model reports 'not configured'", () => {
        const info = collectEnvironmentInfo(
            "1.12.7",
            "1.6.0",
            makeSettings({ modelProvider: "openai" })
        );
        expect(info.modelId).toBe("OpenAI (not configured)");
    });
});

describe("formatEnvironmentInfoAsMarkdown: server URL line", () => {
    test("renders Server URL when present", () => {
        const info = makeInfo({ totalMemoryGB: null, cpuCores: null, arch: null });
        info.modelId = "OpenAI (perplexity/pplx-embed-v1-0.6b)";
        info.serverUrl = "https://openrouter.ai/api/v1";
        const md = formatEnvironmentInfoAsMarkdown(info);
        expect(md).toContain("- **Server URL**: https://openrouter.ai/api/v1");
    });

    test("omits Server URL line when null (builtin/gemini)", () => {
        const md = formatEnvironmentInfoAsMarkdown(
            makeInfo({ totalMemoryGB: null, cpuCores: null, arch: null })
        );
        expect(md).not.toContain("**Server URL**");
    });
});

describe("the server address in a bug report holds no secret", () => {
    const line = (settings: Partial<SimilarNotesSettings>) =>
        formatEnvironmentInfoAsMarkdown(collectEnvironmentInfo("1.12.7", "1.6.0", makeSettings(settings)))
            .split("\n")
            .find((l) => l.startsWith("- **Server URL**: "))
            ?.slice("- **Server URL**: ".length);

    test.each([
        ["https://me:hunter2@host/v1?key=abc", "https://host/v1 (login, query or part of the path removed)"],
        ["https://hunter2@host:8443/v1", "https://host:8443/v1 (login, query or part of the path removed)"],
        ["https://me:hunter@2@host/v1", "https://host/v1 (login, query or part of the path removed)"],
        ["https://host/v1?key=hunter2", "https://host/v1 (login, query or part of the path removed)"],
        ["https://host/v1#hunter2", "https://host/v1 (login, query or part of the path removed)"],
        ["host:1234/v1?key=hunter2", "host:1234/v1 (login, query or part of the path removed)"],
        ["192.168.0.9:1234/v1#hunter2", "192.168.0.9:1234/v1 (login, query or part of the path removed)"],
        ["https://gateway.test/sk-abc123/v1", "https://gateway.test/…/v1 (login, query or part of the path removed)"],
        ["https://me:pw@gateway.test/v1/acct42/my-gw/openai/", "https://gateway.test/v1/…/…/openai/ (login, query or part of the path removed)"],
        ["https://gateway.test/sk-v1", "https://gateway.test/… (login, query or part of the path removed)"],
        ["host:1234/sk-abc123/v1", "host:1234/…/v1 (login, query or part of the path removed)"],
        ["https://host/v1&key=hunter2", "https://host/… (login, query or part of the path removed)"],
    ])("%s", (url, shown) => {
        expect(line({ modelProvider: "openai", openaiUrl: url })).toBe(shown);
        expect(line({ modelProvider: "ollama", ollamaUrl: url })).toBe(shown);
    });

    // No scheme, or a password with a character that ends the host part.
    test.each(["me:hunter2@host/v1", "ftp://me:hunter2@host/v1", "https://me:hun/ter2@host/v1", "https://me:hun?ter2@host/v1", "https://me:hun#ter2@host/v1", "https://hun:123#ter2@host/v1"])(
        "%s is not shown",
        (url) => {
            const shown = line({ modelProvider: "openai", openaiUrl: url });
            expect(shown).toContain("not shown");
            expect(shown).not.toMatch(/hun|ter2/);
        }
    );

    test.each(["https://api.openai.com/v1", "http://localhost:11434", "http://localhost:11434/", "HTTP://Host/v1", "localhost:11434"])(
        "%s stays as typed",
        (url) => expect(line({ modelProvider: "ollama", ollamaUrl: url })).toBe(url)
    );
});
