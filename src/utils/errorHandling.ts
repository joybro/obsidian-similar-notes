import { Notice } from "obsidian";
import { Subject } from "rxjs";
import { MissingApiKeyError } from "@/domain/service/missingApiKey";
import { isNoConnectionError, unreachableAdvice } from "./noConnection";

export { isNoConnectionError };

const PLUGIN_NAME = "Similar Notes";

export interface ErrorHandlerConfig {
    providerName: string;
    errorSubject: Subject<string | null>;
    customPatterns?: ErrorPattern[];
}

export interface ErrorPattern {
    patterns: string[];
    message: string;
}

/**
 * Default error patterns for different provider types
 */
export const GPU_ERROR_PATTERNS: ErrorPattern[] = [
    {
        patterns: ["webgpu", "WebGPU"],
        message: "GPU acceleration failed - try disabling GPU in settings"
    },
    {
        patterns: ["Failed to get GPU adapter"],
        message: "GPU not available - disable GPU acceleration in settings"
    }
];

export const NETWORK_ERROR_PATTERNS: ErrorPattern[] = [
    {
        // "Failed to fetch" is how Chromium (desktop, Android) rejects a fetch
        // that cannot reach the server; WebKit (iOS, iPadOS) says "Load failed".
        patterns: ["network", "fetch", "Load failed"],
        message: "Network error - check your internet connection"
    }
];

/** Whether an error reads as a network failure (NETWORK_ERROR_PATTERNS). */
export function isNetworkError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return NETWORK_ERROR_PATTERNS.some((pattern) =>
        pattern.patterns.some((text) => message.includes(text))
    );
}

// These match only the messages OllamaEmbeddingProvider throws itself: every
// provider's error passes this table, and another server's body can say "not
// available" (Gemini: "free tier is not available in your country").
export const OLLAMA_ERROR_PATTERNS: ErrorPattern[] = [
    {
        patterns: ["Cannot connect to Ollama server"],
        message: "Cannot connect to Ollama server - check if Ollama is running"
    },
    {
        patterns: ["is not available on Ollama server"],
        message: "Model not found - check if model is installed in Ollama"
    }
];

export const TRANSFORMERS_ERROR_PATTERNS: ErrorPattern[] = [
    {
        // transformers.js loads model files at paths like `onnx/model.onnx`.
        // If the repo has no ONNX weights (e.g. safetensors-only), the
        // underlying fetch 404s and the error message embeds that URL.
        // Match the `onnx/` path prefix so we catch both the canonical
        // "Could not locate file: ..." and wrapped "Failed to fetch ..." forms.
        patterns: ["onnx/"],
        message:
            "No ONNX weights found for this model. Try the `onnx-community/...` version on Hugging Face, or switch to a different provider in settings.",
    },
];

export const GEMINI_ERROR_PATTERNS: ErrorPattern[] = [
    {
        patterns: ["API key not valid", "INVALID_API_KEY", "API_KEY_INVALID"],
        message: "Invalid API key - check your Google AI Studio API key"
    },
    {
        patterns: ["quota exceeded", "RESOURCE_EXHAUSTED"],
        message: "API quota exceeded - check your Google AI Studio usage limits"
    },
    {
        // Before the model entry: a refusal can name the model path
        // ("Permission denied for models/..."), and the explicit status is
        // what the user has to fix.
        patterns: ["PERMISSION_DENIED"],
        message: "Permission denied - check your API key permissions"
    },
    {
        // Gemini's 404 body carries "status":"NOT_FOUND" (MODEL_NOT_FOUND
        // contains it too). With the quotes: a web page at a mistyped address
        // can say NOT_FOUND as well. Not "models/": a timeout message carries
        // the request URL, and a Gemini URL has the model path in it.
        patterns: ["model not found", '"NOT_FOUND"', "MODEL_NOT_FOUND"],
        message: "Model not found - check if the model ID is correct"
    }
];

/**
 * A text search asked for while there is no model to search with, for a
 * reason the model settings are not to blame for: the model is being
 * downloaded or loaded, or its download failed (ModelLoadGate).
 */
export class ModelNotReadyError extends Error {
    constructor(readonly state: "downloading" | "loading" | "download-failed") {
        super(`Model not ready: ${state}`);
        this.name = "ModelNotReadyError";
    }
}

/**
 * A text search asked for after a model load that met a rate or usage limit.
 * No search starts that load again (it would spend more of the limit), so
 * waiting is not enough: `advice` is the panel's sentence, which names the way
 * to load again.
 */
export class ModelLoadLimitedError extends Error {
    constructor(readonly advice: string) {
        super(advice);
        this.name = "ModelLoadLimitedError";
    }
}

const NOT_READY = {
    downloading: "the model is still being downloaded. Try again when it's ready.",
    loading: "the model is still loading. Try again in a moment.",
    // Opening a note is what starts a failed download again.
    "download-failed": "couldn't download the model. Check your connection, then open a note to try again.",
} as const;

/** The HTTP status in an error one of our embedding adapters threw, else null. */
function answeredStatus(error: Error): string | null {
    return /^Failed to generate embeddings?: (?:HTTP )?(\d{3})\b/.exec(error.message)?.[1] ?? null;
}

export interface TemporaryServerFailure {
    cause: "error" | "timeout";
    /** The cause as a Notice says it. */
    text: string;
}

/**
 * How the model server failed when Settings holds nothing to fix and waiting
 * may help: an error of its own (5xx) or no answer in time. Not 501: the
 * server says it does not support the request (llama.cpp's server started
 * without embeddings), which waiting does not change. A rate or usage limit
 * (429) has its own sentences (describeSearchFailure).
 */
export function temporaryServerFailure(error: unknown): TemporaryServerFailure | null {
    if (!(error instanceof Error)) return null;
    const status = answeredStatus(error);
    if (error.name === "ProviderRequestTimeoutError" || status === "408") {
        return {
            cause: "timeout",
            text: "the model server didn't answer in time. Wait a moment and try again.",
        };
    }
    if (status?.startsWith("5") && status !== "501") {
        return {
            cause: "error",
            text: `the model server had an error (${status}). Wait a moment and try again.`,
        };
    }
    return null;
}

/**
 * Which limit a server refused for (429), else null: "rate" only when the
 * answer says so, a short limit that waiting clears. That is OpenAI's "Rate
 * limit reached for requests" and slow_down (its error-codes guide), and the
 * rate_limit_exceeded code its responses carry. "usage" is any other 429:
 * spend, credit and usage limits, insufficient_quota and Gemini's
 * RESOURCE_EXHAUSTED may not clear by waiting.
 */
export function limitReached(error: unknown): "rate" | "usage" | null {
    if (!(error instanceof Error) || answeredStatus(error) !== "429") return null;
    return /rate_limit_exceeded|"slow_down"|Rate limit reached for requests/.test(error.message)
        ? "rate"
        : "usage";
}

/**
 * Name the cause of a failed search when it is one we know for sure, else null.
 *
 * Unlike extractUserFriendlyMessage, this never falls back to the raw error
 * text: an unknown failure keeps the generic "check your model settings"
 * notice. Statuses are read only from the messages our embedding adapters
 * throw ("Failed to generate embedding(s): <status>." for OpenAI and Gemini,
 * "...: HTTP <status>." for Ollama), so a number elsewhere is not a status.
 * Obsidian's requestUrl rejects with Chromium's net error name when nothing
 * listens on the server's port (Ollama not running). The other names for a
 * request that reached no server (isNoConnectionError) point to the
 * connection instead. The OpenAI and Gemini clients mark such an error with
 * their own sentence (withUnreachableAdvice), which wins over both.
 *
 * A status alone says less than it seems, so its sentence stays as wide as
 * the status: 401 is an authentication failure (a bad key, but also e.g. an
 * IP allowlist), 403 is any refused access (a region or project permission,
 * not only a key), 404 may be a wrong server URL as well as a missing model,
 * and 429 covers both a short rate limit and an exhausted quota or spending
 * cap, where waiting does not help. Only an explicit code or message in the
 * response body narrows it (API_KEY_INVALID, model_not_found,
 * rate_limit_exceeded, ...).
 */
export function describeSearchFailure(error: unknown): string | null {
    if (!(error instanceof Error)) return null;
    // The model load stopped for a missing key: same cause as the panel line.
    if (error instanceof MissingApiKeyError) {
        return `add your ${error.provider} API key in Settings.`;
    }
    if (error instanceof ModelNotReadyError) return NOT_READY[error.state];
    if (error instanceof ModelLoadLimitedError) return error.advice;
    const message = error.message;

    const status = answeredStatus(error);
    if (status) {
        // Explicit invalid-key answers: Gemini's 400 API_KEY_INVALID, OpenAI's
        // invalid_api_key / "Incorrect API key provided".
        if (/API_KEY_INVALID|API key not valid|invalid_api_key|Incorrect API key/.test(message)) {
            return "the API key was rejected. Check it in settings.";
        }
        switch (status) {
            case "401":
                return "the provider couldn't authenticate the request. Check your API key in settings.";
            case "403":
                return "the provider refused access. Check your account's access settings with the provider.";
            case "404":
                // Ollama: model \"x\" not found (JSON-escaped); OpenAI: model_not_found;
                // Gemini: models/x is not found.
                if (/model_not_found|\bmodels?\b.*\bnot found|\bmodel\b.*\bdoes not exist/i.test(message)) {
                    return "the model wasn't found. Check the model name in settings.";
                }
                return "the model or API address wasn't found. Check the model name and server URL in settings.";
            case "429":
                if (limitReached(error) === "rate") {
                    return "the provider's rate limit was reached. Wait a moment and try again.";
                }
                return "the provider's usage limit was reached. Check your plan and usage limits with the provider.";
        }
    }

    // The client that made the request said what to check: the internet
    // connection for a fixed host, the address and the server for a URL the
    // user typed (a self-hosted server, a mistyped address).
    const advice = unreachableAdvice(error);
    if (advice) return advice.text;
    // "Cannot connect to Ollama server" is the Ollama provider's own error
    // for a load that found no server; a search after such a load fails
    // with it (ModelLoadGate.readyForSearch).
    if (
        message.includes("ERR_CONNECTION_REFUSED") ||
        message.includes("Cannot connect to Ollama server")
    ) {
        return "couldn't reach the model server. If you use Ollama, check that it's running.";
    }
    // No server was reached at all (the host name did not resolve, no
    // network): the model and the key are not what to check.
    if (isNoConnectionError(error)) {
        return "couldn't reach the model server. Check your internet connection.";
    }
    return null;
}

/**
 * The Notice text for a failed text search (semantic search modal and the
 * `;;` link suggest share it): the cause when temporaryServerFailure or
 * describeSearchFailure knows it, otherwise a general sentence. Never the raw error.
 */
export function searchFailureNoticeText(error: unknown): string {
    const cause = temporaryServerFailure(error)?.text ?? describeSearchFailure(error);
    return cause
        ? `Similar Notes: search failed: ${cause}`
        : "Similar Notes: search failed. Check your model settings and try again.";
}

/**
 * Extract a user-friendly error message from the original error
 */
export function extractUserFriendlyMessage(
    errorMessage: string, 
    customPatterns: ErrorPattern[] = []
): string {
    const allPatterns = [
        ...customPatterns,
        ...GPU_ERROR_PATTERNS,
        ...NETWORK_ERROR_PATTERNS,
        ...OLLAMA_ERROR_PATTERNS,
        ...GEMINI_ERROR_PATTERNS
    ];

    // Check against known patterns
    for (const pattern of allPatterns) {
        for (const patternText of pattern.patterns) {
            if (errorMessage.includes(patternText)) {
                return pattern.message;
            }
        }
    }

    // Truncate very long error messages
    if (errorMessage.length > 100) {
        return errorMessage.substring(0, 100) + "...";
    }

    return errorMessage;
}

/**
 * Check if an error is GPU-related and can be retried with CPU
 */
export function isGPUError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    
    const errorMessage = error.message.toLowerCase();
    return GPU_ERROR_PATTERNS.some(pattern => 
        pattern.patterns.some(p => errorMessage.includes(p.toLowerCase()))
    );
}

const LOAD_FAILURE_NOTICE_DURATION = 8000;
const LOAD_FAILURE_COOLDOWN = 60000; // 1 minute

/**
 * The "Failed to load ... model" Notice, at most once a minute per text.
 *
 * A load that could not reach its server is started again each time a note
 * is opened (ModelLoadGate.noteOpened). While the server stays unreachable
 * every one of those loads fails the same way, and without this the same
 * Notice would come up for every note. A load that fails for another reason
 * has another text and shows at once. A load the user asked for (start,
 * Apply, reindex) calls reset first, so it always gets its Notice.
 */
class LoadFailureNotices {
    private shownAt = new Map<string, number>();

    show(message: string): void {
        const now = Date.now();
        const last = this.shownAt.get(message);
        if (last !== undefined && now - last < LOAD_FAILURE_COOLDOWN) {
            return;
        }
        this.shownAt.set(message, now);
        new Notice(message, LOAD_FAILURE_NOTICE_DURATION);
    }

    reset(): void {
        this.shownAt.clear();
    }
}

export const loadFailureNotices = new LoadFailureNotices();

/**
 * Handle embedding provider loading errors in a consistent way
 */
export function handleEmbeddingLoadError(
    error: unknown,
    config: ErrorHandlerConfig
): never {
    // Never the raw error: a provider's answer can be a whole JSON body.
    const userFriendlyMessage = describeIndexFailure(
        error,
        config.customPatterns
    );

    // Show notice to user
    loadFailureNotices.show(
        `${PLUGIN_NAME}: Failed to load ${config.providerName} model: ${userFriendlyMessage}`
    );

    // Emit error state
    config.errorSubject.next(userFriendlyMessage);

    throw error;
}

/**
 * Throttled notice manager for runtime errors
 */
class ThrottledNoticeManager {
    private lastNoticeTime = new Map<string, number>();
    private readonly DEFAULT_COOLDOWN = 60000; // 1 minute

    /**
     * Show a notice with throttling based on error key
     */
    showThrottled(
        errorKey: string,
        message: string,
        duration = 8000,
        cooldown = this.DEFAULT_COOLDOWN
    ): void {
        const now = Date.now();
        const lastTime = this.lastNoticeTime.get(errorKey) || 0;

        if (now - lastTime > cooldown) {
            new Notice(message, duration);
            this.lastNoticeTime.set(errorKey, now);
        }
    }

    /**
     * Reset throttle state for a specific error key or all
     */
    reset(errorKey?: string): void {
        if (errorKey) {
            this.lastNoticeTime.delete(errorKey);
        } else {
            this.lastNoticeTime.clear();
        }
    }
}

// Singleton instance
export const throttledNoticeManager = new ThrottledNoticeManager();

/**
 * Handle embedding runtime errors (during embedText/embedTexts calls)
 */
export function handleEmbeddingRuntimeError(
    error: unknown,
    config: ErrorHandlerConfig
): void {
    // Never the raw error: a provider's answer can be a whole JSON body.
    const userFriendlyMessage = describeIndexFailure(
        error,
        config.customPatterns
    );

    // Show throttled notice to user
    const errorKey = `${config.providerName}-runtime`;
    throttledNoticeManager.showThrottled(
        errorKey,
        `${PLUGIN_NAME}: ${config.providerName} error: ${userFriendlyMessage}`,
        8000
    );

    // Emit error state
    config.errorSubject.next(userFriendlyMessage);
}

/**
 * Extract note name from path
 */
function extractNoteName(notePath: string): string {
    const parts = notePath.split("/");
    return parts[parts.length - 1];
}

const NOTE_FAILURE_NOTICE_DURATION = 8000;
const NOTE_FAILURE_COOLDOWN = 60000; // 1 minute

/**
 * The reason an embedding call failed, for the user (note indexing, model
 * load and runtime Notices): a server failure that can pass, a known cause
 * from the pattern table (with the provider's own patterns first) or
 * describeSearchFailure, else a general
 * pointer to the model settings with the HTTP status when there is one. Never the raw error, which
 * can carry a whole JSON response body (the raw error stays in the console).
 */
export function describeIndexFailure(
    error: unknown,
    customPatterns: ErrorPattern[] = []
): string {
    // Before the patterns: the body of a server error can say "network" or
    // "fetch" about the server's own upstream.
    const temporary = temporaryServerFailure(error);
    if (temporary) return temporary.text;
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof Error ? answeredStatus(error) : null;
    const allPatterns = [
        ...customPatterns,
        // A server that answered was reached, and it ran nothing on this
        // machine's GPU: these words in its answer (the HTML of a web page at a
        // mistyped address has `fetch`) are not about the failure.
        ...(status ? [] : [...GPU_ERROR_PATTERNS, ...NETWORK_ERROR_PATTERNS]),
        ...OLLAMA_ERROR_PATTERNS,
        ...GEMINI_ERROR_PATTERNS,
    ];
    for (const pattern of allPatterns) {
        if (pattern.patterns.some((text) => message.includes(text))) {
            return pattern.message;
        }
    }
    const cause = describeSearchFailure(error);
    if (cause) return cause;
    return status
        ? `HTTP ${status}. Check the model in Settings.`
        : "Check the model in Settings.";
}

// While a server keeps failing, indexing tries again every minute and a few
// other notes fail each time: one outage, not a Notice a minute. Longer than
// the longest pause (NoteIndexingLoop) with room for the requests themselves.
const RETRIED_FAILURE_COOLDOWN = 150000;

interface NoteFailureWindow {
    shownAt: number;
    /** When a note last failed with this reason. */
    seenAt: number;
    notice: Notice;
    /** Whether indexing tries these notes again by itself. */
    retried: boolean;
    /** Notes the visible Notice speaks for. */
    notes: Set<string>;
    /** Notes that failed after the Notice closed, inside the cooldown. */
    pending: Set<string>;
}

/**
 * One Notice per failure reason a minute, however many notes fail with it.
 *
 * A provider that refuses every request fails each note with the same reason.
 * The first note's Notice names it; when another note fails with the same
 * reason while that Notice is still up, the Notice changes to a count
 * ("Couldn't index N notes") so it does not read as one note's problem. Notes
 * that fail after it closed are carried into the next Notice's count once the
 * cooldown ends. A failure indexing waits out and tries again (`retried`) is
 * shown once until it stops for a while. The panel line and status bar keep saying it meanwhile, and
 * the failed notes are counted as errored and can be retried.
 */
class NoteFailureNotices {
    private windows = new Map<string, NoteFailureWindow>();

    show(notePath: string, reason: string, retried = false): void {
        const now = Date.now();
        const current = this.windows.get(reason);
        const sameOutage =
            retried && !!current && now - current.seenAt <= RETRIED_FAILURE_COOLDOWN;

        if (current && (sameOutage || now - current.shownAt <= NOTE_FAILURE_COOLDOWN)) {
            current.seenAt = now;
            if (current.notes.has(notePath) && current.retried >= retried) return;
            current.retried ||= retried;
            if (now - current.shownAt < NOTE_FAILURE_NOTICE_DURATION) {
                current.notes.add(notePath);
                current.notice.setMessage(
                    noteFailureText(current.notes, reason, current.retried)
                );
            } else {
                current.pending.add(notePath);
            }
            return;
        }

        // Notes of an earlier outage were tried again since: do not count them.
        const notes = new Set([...(retried ? [] : (current?.pending ?? [])), notePath]);
        this.windows.set(reason, {
            shownAt: now,
            seenAt: now,
            retried,
            notice: new Notice(
                noteFailureText(notes, reason, retried),
                NOTE_FAILURE_NOTICE_DURATION
            ),
            notes,
            pending: new Set(),
        });
    }

    reset(): void {
        this.windows.clear();
    }
}

function noteFailureText(notes: Set<string>, cause: string, retried: boolean): string {
    const reason = retried
        ? cause.replace("Wait a moment and try again.", "Trying again in a moment.")
        : cause;
    if (notes.size === 1) {
        const [notePath] = notes;
        return `${PLUGIN_NAME}: Failed to process '${extractNoteName(notePath)}': ${reason}`;
    }
    return `${PLUGIN_NAME}: Couldn't index ${notes.size} notes: ${reason}`;
}

export const noteFailureNotices = new NoteFailureNotices();

/**
 * Show the failure notice for a note that failed to index (see
 * NoteFailureNotices for how failures across notes share one Notice).
 * `retried`: indexing tries the note again by itself after a pause
 * (NoteIndexingLoop), so there is nothing for the user to try.
 */
export function showNoteErrorNotice(notePath: string, error: unknown, retried = false): void {
    noteFailureNotices.show(
        notePath,
        describeIndexFailure(error),
        retried && (temporaryServerFailure(error) ?? limitReached(error)) !== null
    );
}
