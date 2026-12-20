import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cmdServe } from "../commands/serve.js";
import { loadConfig } from "../config.js";
import { TOKEN } from "./serve-helper.js";

function vault(toml = "") {
  const dir = mkdtempSync(join(tmpdir(), "vt-serve-cmd-"));
  writeFileSync(join(dir, ".vault-tasks.toml"), toml);
  return loadConfig(dir);
}

/** cmdServe with VT_SERVER_TOKEN set to `token` (undefined unsets it). */
async function serveWith(token: string | undefined, ...args: Parameters<typeof cmdServe>) {
  const saved = process.env["VT_SERVER_TOKEN"];
  if (token === undefined) delete process.env["VT_SERVER_TOKEN"];
  else process.env["VT_SERVER_TOKEN"] = token;
  try {
    await cmdServe(...args);
  } finally {
    if (saved === undefined) delete process.env["VT_SERVER_TOKEN"];
    else process.env["VT_SERVER_TOKEN"] = saved;
  }
}

// Start-up refusals only: every case throws before listening. Serving is
// covered end to end in server.test.ts.
describe("cmdServe", () => {
  it("won't serve a vault that is itself an http client", async () => {
    const config = vault('[backend]\ntype = "http"\nurl = "http://127.0.0.1:1"\n');
    await assert.rejects(serveWith(TOKEN, config, {}), /whose \[backend\] type is "fs"/);
  });

  it("needs a token of at least 16 characters", async () => {
    await assert.rejects(serveWith(undefined, vault(), {}), /at least 16 characters/);
    await assert.rejects(serveWith("short", vault(), {}), /at least 16 characters/);
  });

  it("refuses a port that isn't 0-65535", async () => {
    for (const port of ["-1", "65536", "80a", "", "1e3"]) {
      await assert.rejects(serveWith(TOKEN, vault(), { port }), /Pass --port/, port);
    }
  });
});
