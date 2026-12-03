import { describe, expect, test, vi } from "vitest";
import log from "loglevel";
import { logRejection } from "../logRejection";

describe("logRejection", () => {
    test("logs a rejected promise with its context instead of leaving it unhandled", async () => {
        const spy = vi.spyOn(log, "error").mockImplementation(() => {});
        const error = new Error("boom");
        logRejection(Promise.reject(error), "do work");
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(spy).toHaveBeenCalledWith("[Similar Notes] do work:", error);
        spy.mockRestore();
    });

    test("does nothing for undefined, which an optional-chained call yields before its target exists", () => {
        // Workspace events can fire during startup before the plugin has built
        // the service the handler calls through `?.` (issue #59).
        expect(() => logRejection(undefined, "handle layout change")).not.toThrow();
    });
});
