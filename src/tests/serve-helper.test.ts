import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startEchoServer, startServer, TOKEN } from "./serve-helper.js";

describe("serve-helper", () => {
  it("startServer resolves with the url of a running vt serve that takes TOKEN", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-helper-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[id]\nstrategy = "sequential"\n');
    const { proc, url } = await startServer(dir);
    try {
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
      const res = await fetch(`${url}/v1/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ op: "list", includeArchived: false }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { result: [] });
    } finally {
      proc.kill();
    }
  });

  it("startServer rejects with the server's stderr when vt serve exits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-helper-"));
    await assert.rejects(
      startServer(dir, { VT_SERVER_TOKEN: "short" }),
      /vt serve exited 1: Set VT_SERVER_TOKEN to a random secret of at least 16 characters/
    );
  });

  it("startEchoServer echoes method, x-test header and body with status 201", async () => {
    const { proc, base } = await startEchoServer();
    try {
      const res = await fetch(`${base}/echo`, {
        method: "POST",
        headers: { "x-test": "h" },
        body: "hi",
      });
      assert.equal(res.status, 201);
      assert.equal(await res.text(), "POST h hi");
    } finally {
      proc.kill();
    }
  });
});
