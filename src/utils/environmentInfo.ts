import { Platform } from "obsidian";
import type { SimilarNotesSettings } from "@/application/SettingsService";

export interface SystemInfo {
    totalMemoryGB: number | null;
    cpuCores: number | null;
    arch: string | null;
}

export interface EnvironmentInfo {
    platform: string;
    obsidianVersion: string;
    pluginVersion: string;
    modelProvider: string;
    modelId: string;
    serverUrl: string | null;
    webGPU: boolean;
    system: SystemInfo;
    chunkSettings: {
        includeFrontmatter: boolean;
        excludeFolderPatterns: string[];
        excludeRegexPatternsCount: number;
    };
}

/** The part of Electron's `process` read here; not in Node's own types. */
type ElectronProcess = Partial<Pick<NodeJS.Process, "arch">> & {
    /** Sizes in kilobytes. */
    getSystemMemoryInfo?: () => { total: number };
};

/**
 * Total RAM, logical CPU count, and architecture, for bug reports (the
 * built-in WASM model's failures are memory-sensitive, so RAM is the key
 * signal). Desktop-only: read from Electron's global `process`, so no Node
 * module is loaded. Falls back to nulls on any error.
 */
function collectSystemInfo(): SystemInfo {
    const empty: SystemInfo = {
        totalMemoryGB: null,
        cpuCores: null,
        arch: null,
    };
    if (!Platform.isDesktopApp) {
        return empty;
    }
    try {
        const { process } = window as unknown as { process?: ElectronProcess };
        const memory = process?.getSystemMemoryInfo?.();
        return {
            totalMemoryGB: memory ? Math.round(memory.total / 1024 ** 2) : null,
            cpuCores: navigator.hardwareConcurrency,
            arch: process?.arch ?? null,
        };
    } catch {
        return empty;
    }
}

function getPlatformString(): string {
    if (Platform.isMobileApp) {
        if (Platform.isIosApp) {
            return "Mobile (iOS)";
        }
        if (Platform.isAndroidApp) {
            return "Mobile (Android)";
        }
        return "Mobile";
    }

    if (Platform.isDesktopApp) {
        if (Platform.isMacOS) {
            return "Desktop (macOS)";
        }
        if (Platform.isWin) {
            return "Desktop (Windows)";
        }
        if (Platform.isLinux) {
            return "Desktop (Linux)";
        }
        return "Desktop";
    }

    return "Unknown";
}

function getModelDisplayName(settings: SimilarNotesSettings): string {
    switch (settings.modelProvider) {
        case "ollama":
            return `Ollama (${settings.ollamaModel || "not configured"})`;
        case "openai":
            return `OpenAI (${settings.openaiModel || "not configured"})`;
        case "gemini":
            return `Gemini (${settings.geminiModel || "not configured"})`;
        default:
            return `Built-in (${settings.modelId})`;
    }
}

/**
 * Server URL for providers where it disambiguates the actual backend (real
 * OpenAI vs OpenRouter vs a local server; local vs remote Ollama). Null for
 * providers with a fixed endpoint.
 */
function getServerUrl(settings: SimilarNotesSettings): string | null {
    switch (settings.modelProvider) {
        case "ollama":
            return settings.ollamaUrl || "http://localhost:11434";
        case "openai":
            return settings.openaiUrl || "https://api.openai.com/v1";
        default:
            return null;
    }
}

// Path parts that OpenAI-compatible servers and gateways share. Any other one
// may be a key or an account id ("https://gateway.example/<token>/v1").
const COMMON_PATH_PART =
    /^(?:v\d+(?:alpha|beta)?\d*|api|openai|openai-compatible|compatible-mode|compat|embeddings?|inference|engines|proxy|llm)$/i;

/** The path with every part that may identify the user replaced by "…". */
function shareablePath(address: string): string {
    const path = /^(\s*(?:https?:[\\/]*)?[^\\/]*)([\s\S]*)$/i.exec(address);
    if (!path) return address;
    return path[1] + path[2].replace(/[^\\/]+/g, (part) => (COMMON_PATH_PART.test(part.trim()) ? part : "…"));
}

/**
 * The address as it may appear in a public bug report: no user name, password,
 * query or fragment, and no path part other than the usual ones, since a key
 * can sit in any of them. "/v1" stays: whether it is there is what a report is
 * often about. An address that needs nothing removed stays as typed. An "@"
 * that does not end a login the URL parser found may belong to a password with
 * a "/", "?" or "#" in it: where such a password ends is a guess, so nothing of
 * the address is shown.
 */
export function shareableUrl(url: string): string {
    let parsed: URL | null = null;
    try {
        parsed = new URL(url);
    } catch {
        // Handled below with the other addresses that are not http(s).
    }
    const isHttp = parsed !== null && /^https?:$/.test(parsed.protocol);
    const hasLogin = isHttp && Boolean(parsed?.username || parsed?.password);
    if (url.includes("@") && !hasLogin) return "(not shown: it may hold a password)";
    const withoutLogin = hasLogin ? url.replace(/^(\s*https?:[\\/]*)[^\\/?#]*@/i, "$1") : url;
    const shown = shareablePath(withoutLogin.replace(/[?#][\s\S]*$/, ""));
    return shown === url ? url : `${shown} (login, query or part of the path removed)`;
}

export function collectEnvironmentInfo(
    obsidianVersion: string,
    pluginVersion: string,
    settings: SimilarNotesSettings
): EnvironmentInfo {
    const serverUrl = getServerUrl(settings);
    return {
        platform: getPlatformString(),
        obsidianVersion,
        pluginVersion,
        modelProvider: settings.modelProvider,
        modelId: getModelDisplayName(settings),
        serverUrl: serverUrl === null ? null : shareableUrl(serverUrl),
        webGPU: settings.useGPU,
        system: collectSystemInfo(),
        chunkSettings: {
            includeFrontmatter: settings.includeFrontmatter,
            excludeFolderPatterns: settings.excludeFolderPatterns,
            excludeRegexPatternsCount: settings.excludeRegexPatterns.length,
        },
    };
}

export function formatEnvironmentInfoAsMarkdown(info: EnvironmentInfo): string {
    const lines = ["### Environment", `- **Platform**: ${info.platform}`];

    // System lines only render on platforms where we could read them (desktop).
    if (info.system.cpuCores !== null) {
        const arch = info.system.arch ? ` (${info.system.arch})` : "";
        lines.push(`- **CPU**: ${info.system.cpuCores} cores${arch}`);
    }
    if (info.system.totalMemoryGB !== null) {
        lines.push(`- **Memory**: ${info.system.totalMemoryGB} GB`);
    }

    lines.push(
        `- **Obsidian**: v${info.obsidianVersion}`,
        `- **Plugin**: v${info.pluginVersion}`,
        "",
        "### Settings",
        `- **Model**: ${info.modelId}`
    );

    if (info.serverUrl !== null) {
        lines.push(`- **Server URL**: ${info.serverUrl}`);
    }

    lines.push(
        `- **WebGPU**: ${info.webGPU ? "Enabled" : "Disabled"}`,
        `- **Include Frontmatter**: ${info.chunkSettings.includeFrontmatter ? "Yes" : "No"}`
    );

    return lines.join("\n");
}
