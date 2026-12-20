import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import type { TaskBackend } from "../backend.js";
import { cmdExport, cmdImport, committed, replaceFile } from "../commands/sync.js";
import { type Config, loadConfig } from "../config.js";
import type { Task } from "../task.js";

/** A backend holding fixed tasks, as a remote tracker would hand them to vt export. */
function remote(tasks: { slug: string; text: string; archived?: boolean }[]): TaskBackend {
  const all = tasks.map(({ slug, text, archived }) => ({
    task: { id: slug.split("-")[0], slug, title: slug, filePath: "" } as Task,
    text,
    archived: archived === true,
  }));
  const nope = (): never => {
    throw new Error("not used by vt export");
  };
  return {
    list: () => all.map((t) => t.task),
    isArchived: (task) => all.some((t) => t.task === task && t.archived),
    raw: (task) => all.find((t) => t.task === task)?.text ?? nope(),
    create: nope,
    update: nope,
    claim: nope,
    archive: nope,
  };
}

const quiet = <T>(fn: () => T): T => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

describe("vt export", () => {
  let config: Config;
  let git: (...args: string[]) => void;

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), "vt-sync-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), "");
    config = loadConfig(dir);
    git = (...args) => {
      execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
        cwd: dir,
        stdio: "pipe",
      });
    };
    git("init", "-q");
    mkdirSync(config.archiveDir, { recursive: true });
  });

  const local = (dir: string, name: string) => join(dir, name);

  it("refuses the file backend: there is nothing remote to snapshot", () => {
    assert.throws(() => cmdExport(config), /Set \[backend\] type = "http"/);
    assert.throws(() => cmdImport(config), /vt import sends local task files/);
  });

  it("writes new tasks, then reports them up to date", () => {
    const b = remote([{ slug: "0001-a", text: "A\n" }]);
    quiet(() => cmdExport(config, b));
    assert.equal(readFileSync(local(config.backlogDir, "0001-a.md"), "utf-8"), "A\n");
    const out: string[] = [];
    const log = console.log;
    console.log = (m: string) => out.push(m);
    try {
      cmdExport(config, b);
    } finally {
      console.log = log;
    }
    assert.match(out[0], /Exported 0 changed task file\(s\); 1 already up to date/);
  });

  it("never overwrites an untracked or ignored file, even with a clean git status", () => {
    writeFileSync(join(config.vaultRoot, ".gitignore"), "backlog/0001-a.md\n");
    writeFileSync(local(config.backlogDir, "0001-a.md"), "my notes\n");
    assert.equal(committed(local(config.backlogDir, "0001-a.md"), config.vaultRoot), false);
    assert.throws(
      () => quiet(() => cmdExport(config, remote([{ slug: "0001-a", text: "A\n" }]))),
      /Commit or stash[\s\S]*backlog\/0001-a\.md/
    );
    assert.equal(readFileSync(local(config.backlogDir, "0001-a.md"), "utf-8"), "my notes\n");
  });

  it("never trusts a file whose local edits git is told to hide", () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      writeFileSync(local(config.backlogDir, "0001-a.md"), "open\n");
      git("add", "-A");
      git("commit", "-qm", "x", "--allow-empty");
      git("update-index", flag, "backlog/0001-a.md");
      writeFileSync(local(config.backlogDir, "0001-a.md"), "my hidden edit\n");
      assert.throws(
        () => quiet(() => cmdExport(config, remote([{ slug: "0001-a", text: "A\n" }]))),
        /Commit or stash/,
        flag
      );
      assert.equal(
        readFileSync(local(config.backlogDir, "0001-a.md"), "utf-8"),
        "my hidden edit\n"
      );
      git("update-index", flag.replace("--", "--no-"), "backlog/0001-a.md");
    }
  });

  it("replaceFile leaves a file alone if it changed since it was read", () => {
    const path = local(config.backlogDir, "0001-a.md");
    writeFileSync(path, "saved by an editor just now\n");
    assert.equal(replaceFile(path, "server text\n", "what export read\n"), false);
    assert.equal(readFileSync(path, "utf-8"), "saved by an editor just now\n");
    assert.equal(replaceFile(path, "server text\n", "saved by an editor just now\n"), true);
    assert.equal(readFileSync(path, "utf-8"), "server text\n");
    assert.deepEqual(
      readdirSync(config.backlogDir).filter((f) => f.endsWith(".tmp")),
      [],
      "no temp file left"
    );
  });

  it("moves a clean task archived remotely and gives it the server's text", () => {
    writeFileSync(local(config.backlogDir, "0001-a.md"), "open\n");
    git("add", "-A");
    git("commit", "-qm", "x");
    quiet(() => cmdExport(config, remote([{ slug: "0001-a", text: "done\n", archived: true }])));
    assert.equal(existsSync(local(config.backlogDir, "0001-a.md")), false);
    assert.equal(readFileSync(local(config.archiveDir, "0001-a.md"), "utf-8"), "done\n");
  });

  it("leaves an edited task in place when the server archived it", () => {
    writeFileSync(local(config.backlogDir, "0001-a.md"), "open\n");
    git("add", "-A");
    git("commit", "-qm", "x");
    writeFileSync(local(config.backlogDir, "0001-a.md"), "open, with my edit\n");
    assert.throws(
      () =>
        quiet(() =>
          cmdExport(config, remote([{ slug: "0001-a", text: "done\n", archived: true }]))
        ),
      /Commit or stash/
    );
    assert.equal(
      readFileSync(local(config.backlogDir, "0001-a.md"), "utf-8"),
      "open, with my edit\n"
    );
    assert.equal(existsSync(local(config.archiveDir, "0001-a.md")), false);
  });

  it("lists a stray second copy by its path, without touching it", () => {
    writeFileSync(local(config.archiveDir, "0001-a.md"), "stale copy\n");
    writeFileSync(local(config.backlogDir, "0001-a.md"), "A\n");
    writeFileSync(local(config.backlogDir, "0002-mine.md"), "local only\n");
    const out: string[] = [];
    const log = console.log;
    console.log = (m: string) => out.push(m);
    try {
      cmdExport(config, remote([{ slug: "0001-a", text: "A\n" }]));
    } finally {
      console.log = log;
    }
    assert.match(out.join("\n"), /2 local-only task file/);
    assert.ok(out.includes("  backlog/archive/0001-a.md"), out.join("\n"));
    assert.ok(out.includes("  backlog/0002-mine.md"), out.join("\n"));
    assert.equal(readFileSync(local(config.archiveDir, "0001-a.md"), "utf-8"), "stale copy\n");
  });
});
