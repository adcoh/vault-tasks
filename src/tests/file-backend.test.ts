import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig } from "../config.js";
import { FileTaskBackend } from "../file-backend.js";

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
