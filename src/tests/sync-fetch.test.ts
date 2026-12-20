import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { syncFetch } from "../sync-fetch.js";
import { startEchoServer } from "./serve-helper.js";

describe("syncFetch", () => {
  let proc: ChildProcess;
  let base: string;

  before(async () => {
    ({ proc, base } = await startEchoServer());
  });

  after(() => {
    proc.kill();
  });

  it("returns the status and body, blocking until they arrive", () => {
    const r = syncFetch(`${base}/echo`, { method: "POST", headers: { "x-test": "h" }, body: "hi" });
    assert.deepEqual(r, { status: 201, body: "POST h hi" });
    // The bridge is reused: a second call works the same.
    assert.equal(syncFetch(`${base}/again`, { method: "GET", headers: {} }).status, 201);
  });

  it("turns a refused connection into an actionable error", () => {
    assert.throws(
      () => syncFetch("http://127.0.0.1:1/", { method: "GET", headers: {} }),
      /Check \[backend\] url and that vt serve is running/
    );
  });

  // The worker aborts at timeoutMs and replies; sync-fetch-backstop.test.ts covers a worker that doesn't.
  it("turns a request timeout into an error and keeps serving", () => {
    assert.throws(
      () => syncFetch(`${base}/slow`, { method: "GET", headers: {} }, 300),
      /vt serve is running.*aborted due to timeout/
    );
    assert.equal(syncFetch(`${base}/ok`, { method: "GET", headers: {} }).status, 201);
  });
});
