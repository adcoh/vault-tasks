import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { syncFetch } from "../sync-fetch.js";

// The server runs in a child process: this thread blocks inside syncFetch,
// so an in-process server could never answer.
const SERVER = `
  const http = require("node:http");
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/slow") return; // never answers
      res.writeHead(201, { "content-type": "text/plain" });
      res.end(req.method + " " + req.headers["x-test"] + " " + body);
    });
  });
  s.listen(0, "127.0.0.1", () => console.log(s.address().port));
`;

describe("syncFetch", () => {
  let proc: ChildProcess;
  let base: string;

  before(async () => {
    proc = spawn(process.execPath, ["-e", SERVER], { stdio: ["ignore", "pipe", "inherit"] });
    base = await new Promise<string>((done) => {
      proc.stdout?.once("data", (d: Buffer) => done(`http://127.0.0.1:${d.toString().trim()}`));
    });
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

  // The worker aborts at timeoutMs and replies; the no-reply backstop (timeoutMs + 5 s,
  // then a fresh worker) only fires if the worker itself hangs, which this doesn't test.
  it("turns a request timeout into an error and keeps serving", () => {
    assert.throws(
      () => syncFetch(`${base}/slow`, { method: "GET", headers: {} }, 300),
      /vt serve is running.*aborted due to timeout/
    );
    assert.equal(syncFetch(`${base}/ok`, { method: "GET", headers: {} }).status, 201);
  });
});
