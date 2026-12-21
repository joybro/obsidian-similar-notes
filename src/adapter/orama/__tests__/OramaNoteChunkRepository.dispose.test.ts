import { describe, it, expect, vi, afterEach } from "vitest";
import * as Comlink from "comlink";
import { MessageChannel } from "node:worker_threads";
import { ResourceReleasedError } from "@/infrastructure/IdleResource";

const initStarted = vi.fn();

// A stand-in vector store whose count() never answers, like a request still
// running in the worker thread when the worker is terminated.
class HangingOramaWorker {
    async setLogLevel(): Promise<void> {}
    async init(_size: number, vaultId: string): Promise<boolean> {
        if (vaultId === "blocked-vault") {
            initStarted();
            return new Promise<boolean>(() => {});
        }
        return true;
    }
    count(): Promise<number> {
        return new Promise<number>(() => {});
    }
}

const opened: { close(): void }[] = [];

// A Worker backed by a real Comlink endpoint on a MessageChannel.
vi.mock("../orama.worker", () => ({
    default: class FakeWorker {
        private port;
        constructor() {
            const channel = new MessageChannel();
            Comlink.expose(HangingOramaWorker, channel.port2 as unknown as Comlink.Endpoint);
            this.port = channel.port1;
            opened.push(channel.port1, channel.port2);
        }
        postMessage(message: unknown, transfer?: Transferable[]) {
            this.port.postMessage(message, transfer as never);
        }
        addEventListener(type: string, listener: EventListener) {
            (this.port as unknown as EventTarget).addEventListener(type, listener);
        }
        removeEventListener(type: string, listener: EventListener) {
            (this.port as unknown as EventTarget).removeEventListener(type, listener);
        }
        start() {
            this.port.start();
        }
        terminate() {
            this.port.close();
        }
    },
}));

import { OramaNoteChunkRepository } from "../OramaNoteChunkRepository";
import type { Vault } from "obsidian";

const settledWithin = <T,>(p: Promise<T>, ms: number) =>
    Promise.race([
        p.then(
            () => "resolved",
            (e: unknown) => e
        ),
        new Promise((r) => setTimeout(() => r("still pending"), ms)),
    ]);

describe("OramaNoteChunkRepository requests in flight when the worker goes away", () => {
    afterEach(() => {
        for (const port of opened.splice(0)) port.close();
    });

    it("rejects a pending request as a cancellation when the index is opened again (reindex, model change)", async () => {
        const repo = new OramaNoteChunkRepository({} as Vault);
        await repo.init(4, "vault", true);
        const outcome = settledWithin(repo.count(), 200);

        await repo.init(4, "vault", false);

        expect(await outcome).toBeInstanceOf(ResourceReleasedError);
        await repo.dispose();
    });

    it("rejects a pending request as a cancellation on dispose (plugin unload)", async () => {
        const repo = new OramaNoteChunkRepository({} as Vault);
        await repo.init(4, "vault", true);
        const outcome = settledWithin(repo.count(), 200);

        await repo.dispose();

        expect(await outcome).toBeInstanceOf(ResourceReleasedError);
    });

    it("rejects an index open still waiting on the worker when it is replaced", async () => {
        const repo = new OramaNoteChunkRepository({} as Vault);
        const started = new Promise<void>((resolve) => initStarted.mockImplementationOnce(resolve));
        const outcome = settledWithin(repo.init(4, "blocked-vault", true), 500);
        await started;
        await repo.init(4, "vault", false);
        expect(await outcome).toBeInstanceOf(ResourceReleasedError);
        await repo.dispose();
    });

});
