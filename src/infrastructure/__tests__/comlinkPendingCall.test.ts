import * as Comlink from "comlink";
import { describe, expect, it } from "vitest";

// What a call to a worker that died does today (indexing-status spec §4.8).
// The endpoint stands in for a worker that never answers again: Comlink only
// settles a call when its reply message arrives.
function silentEndpoint(): Comlink.Endpoint {
    return {
        postMessage: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
    };
}

const PENDING = Symbol("pending");
async function settledWithin(promise: Promise<unknown>, ms: number) {
    const timeout = new Promise((resolve) => setTimeout(() => resolve(PENDING), ms));
    return Promise.race([
        promise.then(() => "resolved", () => "rejected"),
        timeout,
    ]);
}

describe("Comlink call to a worker that stopped answering", () => {
    it("never settles, not even after the proxy is released", async () => {
        const remote = Comlink.wrap<{ embed(): Promise<number[]> }>(silentEndpoint());
        const call = remote.embed();
        expect(await settledWithin(call, 20)).toBe(PENDING);

        // Releasing the proxy (what WorkerManager.dispose does) drops the
        // pending reply handlers without rejecting them.
        remote[Comlink.releaseProxy]();
        expect(await settledWithin(call, 20)).toBe(PENDING);
    });
});
