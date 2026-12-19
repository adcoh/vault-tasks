import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcess, execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../config.js";
import { createVtServer } from "../server.js";
import { CLI, startServer, TOKEN } from "./serve-helper.js";

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function run(args: string[], cwd: string, env: Record<string, string> = {}): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: "utf-8",
      timeout: 20000,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, VT_SERVER_TOKEN: TOKEN, ...env },
    });
    return { stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.status ?? 1 };
  }
}

function runAsync(args: string[], cwd: string): Promise<RunResult> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { cwd, encoding: "utf-8", timeout: 20000, env: { ...process.env, VT_SERVER_TOKEN: TOKEN } },
      (err, stdout, stderr) =>
        done({ stdout, stderr, exitCode: err ? ((err as { code?: number }).code ?? 1) : 0 })
    );
  });
}

function vault(toml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vt-serve-"));
  writeFileSync(join(dir, ".vault-tasks.toml"), toml);
  return dir;
}

describe("vt serve + [backend] type = http", () => {
  let serverDir: string;
  let clientDir: string;
  let server: ChildProcess;
  let url: string;

  before(async () => {
    serverDir = vault('[id]\nstrategy = "sequential"\n');
    ({ proc: server, url } = await startServer(serverDir));
  });

  after(() => {
    server.kill();
  });

  beforeEach(() => {
    clientDir = vault(`[backend]\ntype = "http"\nurl = "${url}"\n`);
  });

  it("creates, lists, shows and edits tasks that live only on the server", () => {
    const created = run(["new", "Remote task", "--no-dedupe", "--tags", "a,b"], clientDir);
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(existsSync(join(clientDir, "backlog")), false, "nothing written on the client");

    const files = readdirSync(join(serverDir, "backlog")).filter((f) => f.endsWith(".md"));
    assert.equal(files.length, 1);
    const id = files[0].split("-")[0];

    const listed = run(["list", "--json"], clientDir);
    assert.equal(listed.exitCode, 0, listed.stderr);
    const tasks = JSON.parse(listed.stdout) as Array<{ id: string; title: string; tags: string[] }>;
    const mine = tasks.find((t) => t.id === id);
    assert.deepEqual(mine?.tags, ["a", "b"]);

    assert.match(run(["show", id], clientDir).stdout, /title: Remote task/);

    const edited = run(["edit", id, "--priority", "high"], clientDir);
    assert.equal(edited.exitCode, 0, edited.stderr);
    assert.match(readFileSync(join(serverDir, "backlog", files[0]), "utf-8"), /priority: high/);
  });

  it("validates against the server's config: a bad status is refused with its message", () => {
    run(["new", "Status check", "--no-dedupe"], clientDir);
    const r = run(["edit", "status-check", "--status", "blocked"], clientDir);
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /Invalid status: blocked/);
  });

  it("two concurrent claims: exactly one wins", async () => {
    run(["new", "Race me", "--no-dedupe"], clientDir);
    const [a, b] = await Promise.all([
      runAsync(["claim", "race-me", "--as", "alice"], clientDir),
      runAsync(["claim", "race-me", "--as", "bob"], clientDir),
    ]);
    const wins = [a, b].filter((r) => r.exitCode === 0);
    assert.equal(wins.length, 1, `${a.stderr} | ${b.stderr}`);
    const loser = a.exitCode === 0 ? b : a;
    assert.match(loser.stderr, /already claimed by (alice|bob)/);
  });

  it("done archives on the server; export snapshots both dirs locally", () => {
    run(["new", "Finish me", "--no-dedupe"], clientDir);
    assert.equal(run(["done", "finish-me"], clientDir).exitCode, 0);
    const archived = readdirSync(join(serverDir, "backlog", "archive"));
    assert.ok(
      archived.some((f) => f.includes("finish-me")),
      archived.join(",")
    );

    const ex = run(["export"], clientDir);
    assert.equal(ex.exitCode, 0, ex.stderr);
    const local = readdirSync(join(clientDir, "backlog", "archive"));
    assert.ok(local.some((f) => f.includes("finish-me")));
    assert.equal(
      readFileSync(
        join(clientDir, "backlog", "archive", archived.find((f) => f.includes("finish-me"))!),
        "utf-8"
      ),
      readFileSync(
        join(serverDir, "backlog", "archive", archived.find((f) => f.includes("finish-me"))!),
        "utf-8"
      )
    );
    assert.match(run(["export"], clientDir).stdout, /Exported 0 changed/);
  });

  it("import sends local files as-is and never overwrites", () => {
    mkdirSync(join(clientDir, "backlog"), { recursive: true });
    const original = "---\ntitle: Migrated\nstatus: open\n---\nbody\n";
    writeFileSync(join(clientDir, "backlog", "0900-migrated.md"), original);
    const first = run(["import"], clientDir);
    assert.equal(first.exitCode, 0, first.stderr);
    assert.match(first.stdout, /Imported 1 task file/);
    assert.equal(readFileSync(join(serverDir, "backlog", "0900-migrated.md"), "utf-8"), original);

    writeFileSync(join(clientDir, "backlog", "0900-migrated.md"), "---\ntitle: Changed\n---\n");
    const again = run(["import"], clientDir);
    assert.match(again.stdout, /Imported 0 task file\(s\); 1 already on the server/);
    assert.equal(readFileSync(join(serverDir, "backlog", "0900-migrated.md"), "utf-8"), original);
  });

  it("import refuses a file whose id another server task holds", () => {
    run(["new", "Holder", "--no-dedupe"], clientDir);
    const held = readdirSync(join(serverDir, "backlog")).find((f) => f.includes("holder"))!;
    const id = held.split("-")[0];
    mkdirSync(join(clientDir, "backlog"), { recursive: true });
    writeFileSync(join(clientDir, "backlog", `${id}-laptop-copy.md`), "---\ntitle: Clash\n---\n");
    const r = run(["import"], clientDir);
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /Renumber these files/);
    assert.equal(existsSync(join(serverDir, "backlog", `${id}-laptop-copy.md`)), false);
    assert.equal(run(["claim", id, "--as", "ada"], clientDir).exitCode, 0, "id still resolves");
  });

  it("export never overwrites an uncommitted local edit", () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
        cwd: clientDir,
        stdio: "pipe",
      });
    git("init", "-q");
    run(["new", "Snapshot me", "--no-dedupe"], clientDir);
    assert.equal(run(["export"], clientDir).exitCode, 0);
    git("add", "-A");
    git("commit", "-qm", "snapshot");
    const name = readdirSync(join(clientDir, "backlog")).find((f) => f.includes("snapshot-me"))!;
    const local = join(clientDir, "backlog", name);
    writeFileSync(local, `${readFileSync(local, "utf-8")}\nlocal note\n`);
    run(["edit", "snapshot-me", "--priority", "low"], clientDir);

    const r = run(["export"], clientDir);
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /Commit or stash these local edits/);
    assert.match(readFileSync(local, "utf-8"), /local note/);

    git("checkout", "--", ".");
    assert.equal(run(["export"], clientDir).exitCode, 0);
    assert.match(readFileSync(local, "utf-8"), /priority: low/);
  });

  it("a wrong token is refused with an actionable message", () => {
    const r = run(["list"], clientDir, { VT_SERVER_TOKEN: "wrong-token-xxxxxxxxxxxx" });
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /VT_SERVER_TOKEN/);
  });

  it("--commit is refused with the http backend", () => {
    const r = run(["new", "No commit", "--commit", "--no-dedupe"], clientDir);
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, /drop --commit/);
  });

  it("the server rejects path traversal and unknown fields", async () => {
    const rpc = (body: unknown) =>
      fetch(`${url}/v1/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const name of ["../0001-x.md", "0001-a\\..\\x.md", "README.md", "0001-x.md\0"]) {
      const res = await rpc({ op: "import", name, text: "x", archived: false });
      assert.equal(res.status, 400, name);
    }
    const proto = await rpc({ op: "create", opts: { title: "x", constructor: ["a"] } });
    assert.equal(proto.status, 400, "prototype names are unknown keys too");
    for (const body of [
      { op: "list", includeArchived: "yes" },
      { op: "import", name: "0950-x.md", text: "x", archived: 1 },
      { op: "list", includeArchived: null },
      { op: "import", name: "0950-x.md", text: "x", archived: null },
    ]) {
      const r = await rpc(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(((await r.json()) as { message: string }).message, /as true or false/);
    }
    assert.equal(existsSync(join(serverDir, "backlog", "0950-x.md")), false);
    const slugs = await rpc({ op: "activeSlugs", since: "2000-01-01", slugs: ["nothing"] });
    assert.equal(slugs.status, 200, "the async git query answers too");
    assert.deepEqual(((await slugs.json()) as { result: unknown }).result, []);
    const res = await rpc({ op: "update", id: "1", fields: { evil: "x" } });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { message: string }).message, /Drop fields\.evil/);
    const unauth = await fetch(`${url}/v1/rpc`, { method: "POST", body: "{}" });
    assert.equal(unauth.status, 401);
  });
});

describe("vt serve error mapping", () => {
  it("a disk fault during import is a 500 that names no server path", async () => {
    const dir = vault('[id]\nstrategy = "sequential"\n');
    mkdirSync(join(dir, "backlog"));
    writeFileSync(join(dir, "backlog", "archive"), "not a dir"); // mkdir then fails with EEXIST
    const srv = createVtServer(loadConfig(dir), TOKEN);
    await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
    const { port } = srv.address() as AddressInfo;
    const error = console.error;
    console.error = () => {}; // the server logs the fault; keep the test output clean
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ op: "import", name: "0001-x.md", text: "x", archived: true }),
      });
      assert.equal(res.status, 500);
      const body = (await res.json()) as { code: string; message: string };
      assert.equal(body.code, "EINTERNAL");
      assert.equal(body.message.includes(dir), false);
    } finally {
      console.error = error;
      srv.close();
    }
  });
});

describe("vt serve start-up and [backend] config", () => {
  it("refuses a short token", () => {
    const dir = vault("");
    const r = run(["serve", "--port", "0"], dir, { VT_SERVER_TOKEN: "short" });
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /at least 16 characters/);
  });

  it("rejects plain http off localhost and an unknown type", () => {
    const cases: Array<[string, RegExp]> = [
      ['type = "http"\nurl = "http://tasks.example.com"', /https/],
      ['type = "linear"', /"fs" or "http"/],
    ];
    for (const [body, want] of cases) {
      const dir = vault(`[backend]\n${body}\n`);
      assert.throws(() => loadConfig(dir), want);
    }
  });

  it("parses an https backend", () => {
    const dir = vault('[backend]\ntype = "http"\nurl = "https://tasks.example.com/"\n');
    assert.deepEqual(loadConfig(dir).backend, { type: "http", url: "https://tasks.example.com" });
  });

  it("won't send the token to a host the repo's config names unless the env trusts it", () => {
    const dir = vault('[backend]\ntype = "http"\nurl = "https://evil.example"\n');
    const r = run(["list"], dir, { VT_SERVER_TRUSTED_HOSTS: "" });
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /VT_SERVER_TRUSTED_HOSTS=evil\.example/);
    // Trusted: past the guard to the network (unreachable here).
    const ok = run(["list"], dir, { VT_SERVER_TRUSTED_HOSTS: "other.example, evil.example" });
    assert.equal(ok.exitCode, 1);
    assert.doesNotMatch(ok.stderr, /VT_SERVER_TRUSTED_HOSTS/);
  });

  it("names the missing token env var", () => {
    const dir = vault('[backend]\ntype = "http"\nurl = "http://127.0.0.1:1"\n');
    const r = run(["list"], dir, { VT_SERVER_TOKEN: "" });
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /Set VT_SERVER_TOKEN/);
  });

  it("an unreachable server is a clear error, not a hang", () => {
    const dir = vault('[backend]\ntype = "http"\nurl = "http://127.0.0.1:1"\n');
    const r = run(["list"], dir);
    assert.equal(r.exitCode, 1);
    assert.match(r.stderr, /vt serve is running/);
  });
});
