import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import wt from "node:worker_threads";
import { syncFetch } from "../sync-fetch.js";

// Its own file, so syncFetch's first bridge is built while Worker is swapped.
const RealWorker = wt.Worker;
// A worker that takes requests and never answers them.
const SILENT = `require("node:worker_threads").workerData.port.on("message", () => {});`;

describe("syncFetch no-reply backstop", () => {
  it("gives up on a silent worker, then answers from a fresh real one", () => {
    wt.Worker = class extends RealWorker {
      constructor(_file: string | URL, opts?: wt.WorkerOptions) {
        super(SILENT, { ...opts, eval: true });
      }
    };
    syncBuiltinESMExports();
    try {
      assert.throws(
        () => syncFetch("http://127.0.0.1:1/", { method: "GET", headers: {} }, 100),
        /Check the server is up; no reply from http:\/\/127\.0\.0\.1:1\/ within 100 ms\./
      );
    } finally {
      wt.Worker = RealWorker;
      syncBuiltinESMExports();
    }
    // Only a new bridge reaches the real worker; a kept one would hit the silent worker again.
    assert.throws(
      () => syncFetch("http://127.0.0.1:1/", { method: "GET", headers: {} }),
      /Check \[backend\] url and that vt serve is running/
    );
  });
});
