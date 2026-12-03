import log from "loglevel";

/**
 * Runs a promise fire-and-forget while still handling its rejection: the
 * failure is logged with context instead of surfacing as an unhandled
 * rejection. Use where the caller cannot (or should not) await, such as
 * Obsidian event callbacks and UI click handlers.
 *
 * Accepts undefined so an optional-chained call (`this.service?.run()`) can
 * be passed directly: workspace events fire during startup before the
 * plugin has built its services, and there is nothing to handle then.
 */
export function logRejection(promise: Promise<unknown> | undefined, context: string): void {
    promise?.catch((error: unknown) => {
        log.error(`[Similar Notes] ${context}:`, error);
    });
}
