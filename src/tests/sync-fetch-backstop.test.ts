import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { syncFetch } from "../sync-fetch.js";
import { syncBuiltinESMExports } from "node:module";
import wt from "node:worker_threads";
import { startEchoServer } from "./serve-helper.js";

// Its own file, so syncFetch's first bridge is built while Worker is swapped.
const RealWorker = wt.Worker;
// A worker that answers each request only after syncFetch has given up on it.
const LATE = `
  const { flag, port } = require("node:worker_threads").workerData;
  port.on("message", () => setTimeout(() => {
    port.postMessage({ status: 299, body: "stale" });
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  }, 5600));
`;

describe("syncFetch no-reply backstop", () => {
  let proc: ChildProcess;
  let base: string;

  before(async () => {
    ({ proc, base } = await startEchoServer());
  });

  after(() => {
    proc.kill();
  });

  it("gives up on a worker that doesn't answer in time, then uses a fresh one", () => {
    wt.Worker = class extends RealWorker {
      constructor(_file: string | URL, opts?: wt.WorkerOptions) {
        super(LATE, { ...opts, eval: true });
      }
    };
    syncBuiltinESMExports();
    try {
      assert.throws(
        () => syncFetch(`${base}/first`, { method: "GET", headers: {} }, 100),
        new RegExp(`Check the server is up; no reply from ${base}/first within 100 ms\\.`)
      );
    } finally {
      wt.Worker = RealWorker;
      syncBuiltinESMExports();
    }
    // A kept bridge would block here and return the old worker's late "stale" reply.
    const r = syncFetch(`${base}/echo`, {
      method: "POST",
      headers: { "x-test": "h" },
      body: "fresh",
    });
    assert.deepEqual(r, { status: 201, body: "POST h fresh" });
  });
});
