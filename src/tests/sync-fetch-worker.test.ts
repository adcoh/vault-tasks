import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";

// The worker's own contract, without syncFetch around it: post the reply,
// then set the shared flag to 1 and wake the waiting thread.
describe("sync-fetch worker", () => {
  it("posts an error reply and raises the flag when the request fails", async () => {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(new URL("../sync-fetch-worker.js", import.meta.url), {
      workerData: { flag, port: port2 },
      transferList: [port2],
    });
    try {
      port1.postMessage({ url: "http://127.0.0.1:1/", init: { method: "GET" }, timeoutMs: 5000 });
      // Poll the flag: this test must not block the event loop the way syncFetch does.
      const deadline = Date.now() + 10_000;
      while (Atomics.load(flag, 0) === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(Atomics.load(flag, 0), 1, "the worker raises the flag");
      const reply = receiveMessageOnPort(port1)?.message as { error?: string } | undefined;
      assert.ok(reply?.error, "an error reply, not a status");
      assert.match(reply.error, /ECONNREFUSED|fetch failed/);
    } finally {
      port1.close();
      await worker.terminate();
    }
  });
});
