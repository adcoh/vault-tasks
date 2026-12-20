import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs, {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig } from "../config.js";
import { FileTaskBackend, writeNewFile } from "../file-backend.js";

function backend(): FileTaskBackend {
  const dir = mkdtempSync(join(tmpdir(), "vt-fb-"));
  writeFileSync(join(dir, ".vault-tasks.toml"), '[id]\nstrategy = "sequential"\n');
  return new FileTaskBackend(loadConfig(dir));
}

describe("FileTaskBackend", () => {
  it("removing a blocker that is already gone fails under the lock (a lost race)", () => {
    const b = backend();
    const blocker = b.create({ title: "Blocker" });
    const t = b.create({ title: "Blocked", blockedBy: [blocker.id] });
    b.update(t.id, { removeBlockedBy: [blocker.id] });
    assert.throws(() => b.update(t.id, { removeBlockedBy: [blocker.id] }), /is not blocked by/);
  });

  it("findById reads either dir by exact id; activeSlugs takes only a date", () => {
    const b = backend();
    const t = b.create({ title: "Find me" });
    assert.equal(b.findById(t.id)?.title, "Find me");
    assert.equal(b.findById("9999"), null);
    assert.throws(() => b.activeSlugs("2026-01-01; rm -rf /", []), /YYYY-MM-DD/);
  });

  it("importFile refuses unsafe names and taken ids", () => {
    const b = backend();
    const t = b.create({ title: "Taken" });
    for (const name of ["../0002-x.md", "notes.md", "0002-a\\b.md"]) {
      assert.throws(() => b.importFile(name, "x", false), /task file name/, name);
    }
    assert.throws(
      () => b.importFile(`${t.id}-other.md`, "x", false),
      (e: Error & { code?: string }) => e.code === "EIDTAKEN"
    );
  });

  it("create and import respect an id another process is creating, and leave no lock", () => {
    const b = backend();
    const first = b.create({ title: "First" });
    const backlog = join(first.filePath, "..");
    assert.deepEqual(readdirSync(backlog), [basename(first.filePath)], "lock removed after create");
    // Another process holds id 2 (any stored form: 0002 and 2 share the reservation).
    writeFileSync(join(backlog, ".id-2.lock"), "");
    assert.throws(
      () => b.importFile("0002-other.md", "---\ntitle: Other\n---\n", false),
      /Retry; another process is creating a task with id 0002 \(delete backlog\/\.id-2\.lock/
    );
    assert.equal(b.create({ title: "Second" }).id, "0003", "create moves past a held id");
    rmSync(join(backlog, ".id-2.lock"));
    b.importFile("0002-other.md", "---\ntitle: Other\n---\n", false);
    assert.equal(b.findById("2")?.title, "Other");
    assert.equal(readdirSync(backlog).filter((f) => f.endsWith(".lock")).length, 0);
  });

  it("an id counts as in use in any stored form (0002 and 2-other.md)", () => {
    const b = backend();
    const first = b.create({ title: "First" });
    // An import that landed after create allocated 0002 but before it took the reservation.
    writeFileSync(join(first.filePath, "..", "2-other.md"), "---\ntitle: Other\n---\n");
    const inUse = (id: string) => (b as unknown as { idInUse(id: string): boolean }).idInUse(id);
    assert.equal(inUse("0002"), true);
    assert.equal(inUse("0003"), false);
  });

  it("removes a lock whose close fails, keeping each call's own outcome", () => {
    const b = backend();
    const held = b.create({ title: "Held" });
    const backlog = join(held.filePath, "..");
    // Only closing a lock file fails; a task file's close error must still surface.
    const { openSync: open, closeSync: close } = fs;
    const locks = new Set<number>();
    fs.openSync = ((path: string, flags: string) => {
      const fd = open(path, flags);
      if (String(path).endsWith(".lock")) locks.add(fd);
      return fd;
    }) as typeof fs.openSync;
    fs.closeSync = (fd: number) => {
      close(fd);
      if (locks.delete(fd)) throw new Error("close failed");
    };
    syncBuiltinESMExports();
    try {
      assert.equal(b.create({ title: "Saved" }).title, "Saved", "a saved task is a success");
      assert.throws(() => b.importFile(`${held.id}-dup.md`, "x", false), { code: "EIDTAKEN" });
      assert.equal(b.update(held.id, { priority: "low" }).priority, "low");
    } finally {
      fs.openSync = open;
      fs.closeSync = close;
      syncBuiltinESMExports();
    }
    assert.equal(locks.size, 0, "every lock close was attempted");
    assert.deepEqual(
      readdirSync(backlog).filter((f) => f.endsWith(".lock")),
      []
    );
  });

  it("a failed lock removal doesn't hide the call's own error", () => {
    const b = backend();
    const held = b.create({ title: "Held" });
    const rm = fs.rmSync;
    fs.rmSync = ((path: string, opts?: fs.RmOptions) => {
      if (String(path).endsWith(".lock"))
        throw Object.assign(new Error("rm failed"), { code: "EPERM" });
      rm(path, opts);
    }) as typeof fs.rmSync;
    syncBuiltinESMExports();
    try {
      assert.throws(() => b.importFile(`${held.id}-dup.md`, "x", false), { code: "EIDTAKEN" });
      assert.throws(() => b.update(held.id, { status: "nope" }), /Invalid status: nope/);
    } finally {
      fs.rmSync = rm;
      syncBuiltinESMExports();
    }
  });

  it("writeNewFile removes the file when the write fails, and rethrows that error", () => {
    const path = join(mkdtempSync(join(tmpdir(), "vt-wnf-")), "0001-x.md");
    // Data Node can't write: the file is created, then the write throws.
    const bad = 42 as unknown as string;
    assert.throws(() => writeNewFile(path, bad), { code: "ERR_INVALID_ARG_TYPE" });
    assert.equal(existsSync(path), false, "no empty file left behind");
    writeNewFile(path, "retry works\n");
    assert.equal(readFileSync(path, "utf-8"), "retry works\n");
    assert.throws(() => writeNewFile(path, "again"), { code: "EEXIST" });
  });

  it("writeNewFile still removes the file if closing it fails too", () => {
    const path = join(mkdtempSync(join(tmpdir(), "vt-wnf-")), "0001-x.md");
    const close = fs.closeSync;
    // Swap the builtin for one that closes, then throws; syncBuiltinESMExports
    // makes file-backend's named import see it.
    fs.closeSync = (fd: number) => {
      close(fd);
      throw new Error("close failed");
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => writeNewFile(path, 42 as unknown as string), {
        code: "ERR_INVALID_ARG_TYPE",
      });
    } finally {
      fs.closeSync = close;
      syncBuiltinESMExports();
    }
    assert.equal(existsSync(path), false, "unlink still ran");
  });

  it("restores the task file when the archive move fails", () => {
    const b = backend();
    const t = b.create({ title: "Finish me" });
    const before = readFileSync(t.filePath, "utf-8");
    const rename = fs.renameSync;
    fs.renameSync = () => {
      throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => b.update(t.id, { status: "done" }), { code: "EXDEV" });
    } finally {
      fs.renameSync = rename;
      syncBuiltinESMExports();
    }
    assert.equal(readFileSync(t.filePath, "utf-8"), before);
  });

  it("refuses to pick one of two files that share an id", () => {
    const b = backend();
    const a = b.create({ title: "First" });
    const dir = join(a.filePath, "..");
    writeFileSync(join(dir, `${a.id}-second.md`), "---\ntitle: Second\nstatus: open\n---\n");
    assert.throws(() => b.update(a.id, { priority: "low" }), /Renumber all but one of .*share id/);
    assert.throws(() => b.claim(a.id, "ada"), /share id/);
    assert.equal(readFileSync(a.filePath, "utf-8").includes("priority: low"), false);
  });
});
