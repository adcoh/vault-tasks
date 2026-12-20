import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { type Config, loadConfig } from "../config.js";
import { HttpTaskBackend, parseServerUrl } from "../http-backend.js";
import { startServer, TOKEN } from "./serve-helper.js";

function vault(toml: string): Config {
  const dir = mkdtempSync(join(tmpdir(), "vt-http-"));
  writeFileSync(join(dir, ".vault-tasks.toml"), toml);
  return loadConfig(dir);
}

/** Run `fn` with these env vars set (undefined unsets), then restore them. */
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const put = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  put(env);
  try {
    return fn();
  } finally {
    put(saved);
  }
}

describe("parseServerUrl", () => {
  it("takes https anywhere and http only on loopback", () => {
    for (const ok of [
      "https://tasks.example.com",
      "http://localhost:1",
      "http://127.0.0.2",
      "http://[::1]:9",
    ]) {
      assert.doesNotThrow(() => parseServerUrl(ok), ok);
    }
    assert.throws(() => parseServerUrl("http://tasks.example.com"), /Use an https/);
    assert.throws(() => parseServerUrl("ftp://localhost"), /Use an https/);
    assert.throws(() => parseServerUrl("not a url"), /Set \[backend\] url/);
    for (const bad of [
      "https://h.example/?x=1",
      "https://h.example/#f",
      "https://u:p@h.example/",
    ]) {
      assert.throws(() => parseServerUrl(bad), /Drop the query, fragment and credentials/, bad);
    }
    assert.throws(() => parseServerUrl(undefined), /Set \[backend\] url/);
  });
});

describe("HttpTaskBackend constructor", () => {
  const config = vault("");
  const make = (url: string) => new HttpTaskBackend(config, { type: "http", url });

  it("refuses plain http off loopback even when built directly", () => {
    withEnv({ VT_SERVER_TOKEN: TOKEN, VT_SERVER_TRUSTED_HOSTS: "evil.example" }, () => {
      assert.throws(() => make("http://evil.example"), /Use an https/);
    });
  });

  it("sends the token only to loopback or a trusted host", () => {
    withEnv({ VT_SERVER_TOKEN: TOKEN, VT_SERVER_TRUSTED_HOSTS: undefined }, () => {
      assert.throws(() => make("https://evil.example"), /VT_SERVER_TRUSTED_HOSTS=evil\.example/);
      assert.doesNotThrow(() => make("http://127.0.0.1:1"));
    });
    withEnv({ VT_SERVER_TOKEN: TOKEN, VT_SERVER_TRUSTED_HOSTS: " Evil.Example ,x" }, () => {
      assert.doesNotThrow(() => make("https://evil.example"));
    });
  });

  it("needs VT_SERVER_TOKEN", () => {
    withEnv({ VT_SERVER_TOKEN: undefined }, () => {
      assert.throws(() => make("http://127.0.0.1:1"), /Set VT_SERVER_TOKEN/);
    });
  });
});

describe("HttpTaskBackend against vt serve", () => {
  let server: ChildProcess;
  let url: string;

  before(async () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-http-srv-"));
    // The server keeps tasks under other dirs than the client: paths must not leak through.
    writeFileSync(
      join(dir, ".vault-tasks.toml"),
      '[id]\nstrategy = "sequential"\n[paths]\nbacklog_dir = "srv/tasks"\n'
    );
    ({ proc: server, url } = await startServer(dir));
  });

  after(() => {
    server.kill();
  });

  it("puts each task's filePath in this vault's own dirs; trailing slashes are fine", () => {
    const config = vault("");
    withEnv({ VT_SERVER_TOKEN: TOKEN }, () => {
      const b = new HttpTaskBackend(config, { type: "http", url: `${url}//` });
      // A path prefix (a reverse proxy) is kept: the server here answers only /v1/rpc, so 404.
      const prefixed = new HttpTaskBackend(config, { type: "http", url: `${url}/vt/` });
      assert.throws(() => prefixed.list(false), /POST \/v1\/rpc is the only endpoint/);
      const t = b.create({ title: "Where am I" });
      assert.equal(t.filePath, join(config.backlogDir, `${t.slug}.md`));
      b.update(t.id, { status: "done" }); // auto-archived on the server
      const done = b.list(true).find((x) => x.id === t.id);
      assert.ok(done && b.isArchived(done));
      assert.equal(done.filePath, join(config.archiveDir, `${t.slug}.md`));
    });
  });

  it("throws the server's refusal with its code", () => {
    withEnv({ VT_SERVER_TOKEN: TOKEN }, () => {
      const b = new HttpTaskBackend(vault(""), { type: "http", url });
      assert.throws(
        () => b.update("9999", { status: "open" }),
        (err: Error & { code?: string }) => err.code === "EREFUSED"
      );
    });
  });
});
