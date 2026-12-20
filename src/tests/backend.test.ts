import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TaskBackend } from "../backend.js";
import { loadConfig } from "../config.js";
import { FileTaskBackend } from "../file-backend.js";

// The TaskBackend contract, run against the shipped file backend. A new backend
// can run these same cases against itself.
function fresh(extra = ""): TaskBackend {
  const dir = mkdtempSync(join(tmpdir(), "vt-contract-"));
  writeFileSync(join(dir, ".vault-tasks.toml"), `[id]\nstrategy = "sequential"\n${extra}`);
  return new FileTaskBackend(loadConfig(dir));
}

describe("TaskBackend contract (FileTaskBackend)", () => {
  it("create assigns distinct ids; list sees them; raw is markdown", () => {
    const b = fresh();
    const a = b.create({ title: "One" });
    const c = b.create({ title: "Two", tags: ["x"] });
    assert.notEqual(a.id, c.id);
    assert.deepEqual(
      b
        .list(false)
        .map((t) => t.title)
        .sort(),
      ["One", "Two"]
    );
    assert.match(b.raw(c), /^---\n[\s\S]*title: Two[\s\S]*\n---\n/);
  });

  it("update applies fields and refuses an unknown status", () => {
    const b = fresh();
    const t = b.create({ title: "Edit me" });
    assert.equal(b.update(t.id, { priority: "high", tags: ["y"] }).priority, "high");
    assert.throws(() => b.update(t.id, { status: "nope" }), /Invalid status: nope/);
    assert.equal(b.list(false)[0].status, "open");
  });

  it("claim is idempotent for the holder and refuses anyone else", () => {
    const b = fresh();
    const t = b.create({ title: "Claim me" });
    assert.equal(b.claim(t.id, "ada").status, "in-progress");
    assert.equal(b.claim(t.id, "ada").assignee, "ada");
    assert.throws(() => b.claim(t.id, "bob"), /ada/);
  });

  it("archive files away a closed task and returns null for a reopened one", () => {
    const b = fresh("[task]\nauto_archive = false\n");
    const done = b.create({ title: "Done one" });
    const open = b.create({ title: "Open one" });
    b.update(done.id, { status: "done" });
    const archived = b.archive(done.id);
    assert.ok(archived && b.isArchived(archived));
    assert.equal(b.archive(open.id), null);
    assert.deepEqual(
      b.list(false).map((t) => t.title),
      ["Open one"]
    );
    assert.equal(b.list(true).length, 2);
  });
});
