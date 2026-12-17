import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Config } from "../config.js";
import { parseTaskIdFromFilename, TaskStore } from "../store.js";

function makeConfig(dir: string): Config {
  return {
    vaultRoot: dir,
    backlogDir: join(dir, "backlog"),
    archiveDir: join(dir, "backlog", "archive"),
    journalDir: join(dir, "journal"),
    projectsDir: join(dir, "projects"),
    evergreenDir: join(dir, "evergreen"),
    statuses: ["open", "in-progress", "done", "wont-do"],
    priorities: ["high", "medium", "low"],
    defaultPriority: "medium",
    defaultStatus: "open",
    archiveStatuses: ["done", "wont-do"],
    autoArchive: true,
    idStrategy: "sequential",
    padWidth: 4,
    slugMaxLength: 60,
    dedupeThreshold: 0.5,
    dedupeScanLimit: 500,
    project: { name: "", qualityCommand: "", testCommand: "", standardTags: [] },
    lint: {
      referenceDir: join(dir, "references"),
      referenceExclude: [],
      templateSourceDirs: [],
      templateSourceFiles: [],
      templatePatterns: [],
      skipDirs: [".git", "node_modules"],
      evergreenConventions: {
        requireFrontmatter: true,
        requireTitleField: true,
        requireTagsField: true,
        requireRelatedSection: true,
        requireBodyWikilink: true,
      },
      suggestionThreshold: 0.6,
    },
    search: {
      embeddingProvider: "ollama",
      embeddingModel: "nomic-embed-text",
      embeddingDimensions: null,
      embeddingEndpoint: "",
      embeddingApiKeyEnv: "",
    },
  };
}

describe("TaskStore", () => {
  let dir: string;
  let store: TaskStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vt-test-"));
    store = new TaskStore(makeConfig(dir));
  });

  it("creates a task", () => {
    const task = store.create({ title: "Test task" });
    assert.equal(task.id, "0001");
    assert.equal(task.title, "Test task");
    assert.equal(task.status, "open");
    assert.equal(task.priority, "medium");
    assert.ok(existsSync(task.filePath));
  });

  it("creates tasks with incrementing IDs", () => {
    const t1 = store.create({ title: "First" });
    const t2 = store.create({ title: "Second" });
    assert.equal(t1.id, "0001");
    assert.equal(t2.id, "0002");
  });

  it("loads all tasks", () => {
    store.create({ title: "A" });
    store.create({ title: "B" });
    const tasks = store.loadAll();
    assert.equal(tasks.length, 2);
  });

  it("finds task by numeric ID", () => {
    store.create({ title: "Find me" });
    const found = store.find("1");
    assert.equal(found.title, "Find me");
  });

  it("finds task by substring", () => {
    store.create({ title: "Fix the login bug" });
    const found = store.find("login");
    assert.equal(found.title, "Fix the login bug");
  });

  it("throws on ambiguous match", () => {
    store.create({ title: "Fix login" });
    store.create({ title: "Fix login page" });
    assert.throws(() => store.find("login"), /Ambiguous/);
  });

  it("throws on no match", () => {
    store.create({ title: "Something" });
    assert.throws(() => store.find("nonexistent"), /No task matching/);
  });

  it("sets status to done and auto-archives", () => {
    store.create({ title: "To complete" });
    const updated = store.setStatus("1", "done");
    assert.equal(updated.status, "done");
    assert.ok(updated.filePath.includes("archive"));

    // Should not appear in normal loadAll
    const tasks = store.loadAll();
    assert.equal(tasks.length, 0);

    // Should appear with includeArchived
    const all = store.loadAll(true);
    assert.equal(all.length, 1);
  });

  it("searches by keyword", () => {
    store.create({ title: "Auth bug" });
    store.create({ title: "UI tweak" });
    const results = store.search("auth");
    assert.equal(results.length, 1);
    assert.equal(results[0].title, "Auth bug");
  });

  it("counts tags", () => {
    store.create({ title: "A", tags: ["ui", "auth"] });
    store.create({ title: "B", tags: ["auth"] });
    const tags = store.allTags();
    assert.equal(tags.get("auth"), 2);
    assert.equal(tags.get("ui"), 1);
  });

  it("updates priority", () => {
    store.create({ title: "Low pri" });
    const updated = store.update("1", { priority: "high" });
    assert.equal(updated.priority, "high");

    // Verify it persisted
    const reloaded = store.find("1");
    assert.equal(reloaded.priority, "high");
  });

  it("preserves extra meta fields", () => {
    const task = store.create({ title: "With extra" });
    // Manually add an extra field to the file
    const content = readFileSync(task.filePath, "utf-8");
    // Insert extra field before the closing ---
    const modified = content.replace("\n---\n", "\ndue: 2026-04-15\n---\n");
    writeFileSync(task.filePath, modified);

    const reloaded = store.find("1");
    assert.equal(reloaded.extraMeta["due"], "2026-04-15");

    // Update and verify extra meta survives
    store.update("1", { priority: "high" });
    const afterUpdate = store.find("1");
    assert.equal(afterUpdate.extraMeta["due"], "2026-04-15");
  });

  it("keeps extra meta fields below the known fields on update", () => {
    // Falsifying test for the diff-noise bug where `taskToMarkdown` spread
    // `...extraMeta` BEFORE the known keys, drifting custom frontmatter
    // (e.g. `oncall_fix_kind`) to the top of the block on every write.
    // The relative order of `title`, `status`, `priority`, `tags`,
    // `created`, `source` must come before any extra key after an update.
    const task = store.create({ title: "Order check" });
    const content = readFileSync(task.filePath, "utf-8");
    const modified = content.replace("\n---\n", "\noncall_fix_kind: real-bug\n---\n");
    writeFileSync(task.filePath, modified);

    store.update("1", { priority: "high" });

    const afterUpdate = readFileSync(task.filePath, "utf-8");
    // Pin against ALL known keys, not just the first. The original bug
    // moved every known key below extras; a regression where only one
    // known key (e.g. `source`) drifted would slip past a `title < extra`
    // assertion.
    const extraIdx = afterUpdate.indexOf("oncall_fix_kind:");
    assert.ok(extraIdx >= 0, "extra meta key must be present");
    for (const knownKey of ["title:", "status:", "priority:", "tags:", "created:", "source:"]) {
      const knownIdx = afterUpdate.indexOf(knownKey);
      assert.ok(knownIdx >= 0, `${knownKey} must be present`);
      assert.ok(
        knownIdx < extraIdx,
        `${knownKey} must appear before extras; got ${knownKey}@${knownIdx} extra@${extraIdx}`
      );
    }
  });

  it("rejects invalid priority", () => {
    assert.throws(() => store.create({ title: "Bad", priority: "urgent" }), /Invalid priority/);
  });

  it("rejects invalid status", () => {
    store.create({ title: "Test" });
    assert.throws(() => store.setStatus("1", "blocked"), /Invalid status/);
  });

  it("find shows descriptive error for archived tasks", () => {
    store.create({ title: "To archive" });
    store.setStatus("1", "done");
    assert.throws(() => store.find("1"), /archived/i);
  });

  it("findIncludingArchive returns archived tasks without throwing", () => {
    store.create({ title: "Active task" });
    const _archived = store.create({ title: "To archive" });
    store.setStatus("2", "done");
    const t = store.findIncludingArchive("2");
    assert.equal(t.title, "To archive");
    assert.ok(t.filePath.includes("archive"));
    // Backlog matches still take precedence over archive matches.
    const active = store.findIncludingArchive("1");
    assert.equal(active.title, "Active task");
    assert.ok(!active.filePath.includes("archive"));
  });

  it("findIncludingArchive throws when nothing matches", () => {
    assert.throws(() => store.findIncludingArchive("9999"), /No task matching/);
  });

  it("update with status=done auto-archives", () => {
    store.create({ title: "Update archive" });
    const task = store.update("1", { status: "done" });
    assert.equal(task.status, "done");
    assert.ok(task.filePath.includes("archive"));
  });

  it("update with tags changes tags", () => {
    store.create({ title: "Tag me" });
    const task = store.update("1", { tags: ["new-tag", "other"] });
    assert.deepEqual(task.tags, ["new-tag", "other"]);
    // Verify persistence
    const reloaded = store.find("1");
    assert.deepEqual(reloaded.tags, ["new-tag", "other"]);
  });

  it("setStatus delegates to update", () => {
    store.create({ title: "Delegate test" });
    const task = store.setStatus("1", "in-progress");
    assert.equal(task.status, "in-progress");
  });

  it("archiveCompleted moves done and wont-do tasks", () => {
    const config = makeConfig(dir);
    config.autoArchive = false;
    const noAutoStore = new TaskStore(config);
    noAutoStore.create({ title: "Keep" });
    noAutoStore.create({ title: "Done one" });
    noAutoStore.create({ title: "Wont do" });
    noAutoStore.update("2", { status: "done" });
    noAutoStore.update("3", { status: "wont-do" });

    const archived = noAutoStore.archiveCompleted();
    assert.equal(archived.length, 2);

    const remaining = noAutoStore.loadAll();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].title, "Keep");
  });

  it("autoArchive=false does not move done tasks", () => {
    const config = makeConfig(dir);
    config.autoArchive = false;
    const noAutoStore = new TaskStore(config);
    noAutoStore.create({ title: "Stay here" });
    const task = noAutoStore.setStatus("1", "done");
    assert.ok(!task.filePath.includes("archive"));
    // Task should still be findable in backlog
    const found = noAutoStore.find("1");
    assert.equal(found.status, "done");
  });

  it("loadAll excludes non-task markdown files", () => {
    store.create({ title: "Real task" });
    // Create a non-task markdown file in backlog dir
    writeFileSync(join(dir, "backlog", "README.md"), "# Notes\n");
    const tasks = store.loadAll();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, "Real task");
  });

  it("search matches body content", () => {
    store.create({ title: "Generic title", body: "# Notes\nThe auth module needs fixing\n" });
    const results = store.search("auth");
    assert.equal(results.length, 1);
  });

  it("search with includeArchived finds archived tasks", () => {
    store.create({ title: "Searchable" });
    store.setStatus("1", "done");
    const results = store.search("searchable", true);
    assert.equal(results.length, 1);
  });

  it("archiveTask throws if destination exists", () => {
    store.create({ title: "First task" });
    store.create({ title: "Second task" });
    store.setStatus("1", "done");
    // Manually create a file at the archive destination for task 2
    mkdirSync(join(dir, "backlog", "archive"), { recursive: true });
    writeFileSync(join(dir, "backlog", "archive", "0002-second-task.md"), "conflicting");
    assert.throws(() => store.setStatus("2", "done"), /already exists/i);
  });

  it("loadAll returns tasks sorted by filename", () => {
    store.create({ title: "Second" });
    store.create({ title: "First" });
    const tasks = store.loadAll();
    assert.ok(tasks[0].id < tasks[1].id);
  });

  it("extraMeta cannot overwrite standard fields", () => {
    const task = store.create({ title: "Safe" });
    // Manually add extraMeta that tries to overwrite status
    const content = readFileSync(task.filePath, "utf-8");
    const modified = content.replace("\n---\n", "\ncustom_status: hacked\n---\n");
    writeFileSync(task.filePath, modified);

    // Update and verify status is not overwritten
    store.update("1", { priority: "high" });
    const reloaded = store.find("1");
    assert.equal(reloaded.status, "open");
    assert.equal(reloaded.extraMeta["custom_status"], "hacked");
  });

  it("ignores files with non-strict ID prefixes", () => {
    store.create({ title: "Real task" });
    // Filenames that look "task-like" but don't match strict ID formats
    // (alphanumeric prefix but not a canonical ULID or a numeric ID) must be
    // filtered out of listing, lookup, and dedupe.
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(join(dir, "backlog", "notes-about-x.md"), "# notes\n");
    writeFileSync(join(dir, "backlog", "README.md"), "# readme\n");
    // ULID with illegal char (L) — should be rejected
    writeFileSync(
      join(dir, "backlog", "01ARZ3NDLKTSV4RRGSSFQ9XNHY-bad.md"),
      "---\ntitle: bad\n---\n"
    );

    const tasks = store.loadAll();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, "Real task");

    // find() must not surface any of the non-task files by substring either
    assert.throws(() => store.find("notes"), /No task matching/);
    assert.throws(() => store.find("README"), /No task matching/);
  });

  it("ambiguous-match error includes next-step guidance", () => {
    store.create({ title: "Fix login" });
    store.create({ title: "Fix login page" });
    try {
      store.find("login");
      assert.fail("expected an error");
    } catch (err) {
      const msg = (err as Error).message;
      assert.match(msg, /Ambiguous match/);
      assert.match(msg, /more characters|full filename/i);
    }
  });

  it("loadRecent caps results at limit, preferring newest", () => {
    for (let i = 0; i < 10; i++) {
      store.create({ title: `Task ${i}` });
    }
    const recent = store.loadRecent(3);
    assert.equal(recent.length, 3);
    // Sequential IDs: 0008, 0009, 0010 are newest
    assert.deepEqual(recent.map((t) => t.id).sort(), ["0008", "0009", "0010"]);
  });

  it("loadRecent with limit=0 returns all tasks", () => {
    store.create({ title: "A" });
    store.create({ title: "B" });
    const all = store.loadRecent(0);
    assert.equal(all.length, 2);
  });
});

describe("parseTaskIdFromFilename", () => {
  it("accepts canonical ULID filenames", () => {
    assert.equal(
      parseTaskIdFromFilename("01HYXABCDEFGHJKMNPQRSTVWXY-title.md"),
      "01HYXABCDEFGHJKMNPQRSTVWXY"
    );
  });

  it("accepts sequential filenames", () => {
    assert.equal(parseTaskIdFromFilename("0001-title.md"), "0001");
    assert.equal(parseTaskIdFromFilename("42-title.md"), "42");
  });

  it("accepts 14-digit timestamp filenames", () => {
    assert.equal(parseTaskIdFromFilename("20260413120000-title.md"), "20260413120000");
  });

  it("rejects ULIDs containing excluded chars (I/L/O/U)", () => {
    // 26 chars but includes forbidden letters — must be rejected to keep
    // lookup/list behavior consistent with the ULID generator's strictness.
    assert.equal(parseTaskIdFromFilename("01ARZ3NDLKTSV4RRGSSFQ9XNHY-x.md"), null);
  });

  it("rejects non-task markdown filenames", () => {
    assert.equal(parseTaskIdFromFilename("notes-about-x.md"), null);
    assert.equal(parseTaskIdFromFilename("README.md"), null);
    assert.equal(parseTaskIdFromFilename("abc-def.md"), null);
    assert.equal(parseTaskIdFromFilename(".hidden.md"), null);
  });

  it("rejects non-.md files", () => {
    assert.equal(parseTaskIdFromFilename("0001-title.txt"), null);
    assert.equal(parseTaskIdFromFilename("0001-title"), null);
  });
});

describe("TaskStore — parent, blocked_by, assignee", () => {
  let dir: string;
  let store: TaskStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vt-links-"));
    store = new TaskStore(makeConfig(dir));
  });

  it("defaults the new fields and writes nothing for them", () => {
    const t = store.create({ title: "Plain" });
    assert.equal(t.parent, "");
    assert.deepStrictEqual(t.blockedBy, []);
    assert.equal(t.assignee, "");
    const text = readFileSync(t.filePath, "utf-8");
    assert.ok(!/parent|blocked_by|assignee/.test(text), text);
  });

  it("create resolves --parent and --blocked-by refs to canonical ids", () => {
    store.create({ title: "Map" });
    store.create({ title: "Blocker" });
    const child = store.create({ title: "Child", parent: "1", blockedBy: ["2", "Map"] });
    assert.equal(child.parent, "0001");
    assert.deepStrictEqual(child.blockedBy, ["0002", "0001"]);
    const found = store.find("3");
    assert.equal(found.parent, "0001");
    assert.deepStrictEqual(found.blockedBy, ["0002", "0001"]);
    assert.deepStrictEqual(found.extraMeta, {});
  });

  it("create rejects an unknown ref and writes no file", () => {
    assert.throws(() => store.create({ title: "Orphan", parent: "99" }), /No task matching '99'/);
    assert.throws(
      () => store.create({ title: "Orphan", blockedBy: ["98"] }),
      /No task matching '98'/
    );
    assert.deepStrictEqual(store.loadAll(), []);
  });

  it("reads assignee from frontmatter as a first-class field", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(
      join(dir, "backlog", "0001-x.md"),
      "---\ntitle: X\nstatus: open\nassignee: ada\nblocked_by: 0002\n---\n"
    );
    const t = store.find("1");
    assert.equal(t.assignee, "ada");
    assert.deepStrictEqual(t.blockedBy, ["0002"]); // scalar normalised to a list
    assert.deepStrictEqual(t.extraMeta, {});
  });

  it("update sets parent and adds/removes blockers without duplicates", () => {
    store.create({ title: "A" });
    store.create({ title: "B" });
    store.create({ title: "C" });
    store.update("3", { parent: "1", addBlockedBy: ["2", "2"] });
    assert.deepStrictEqual(store.find("3").blockedBy, ["0002"]);
    assert.equal(store.find("3").parent, "0001");
    store.update("3", { addBlockedBy: ["1"] });
    store.update("3", { removeBlockedBy: ["2"] });
    assert.deepStrictEqual(store.find("3").blockedBy, ["0001"]);
  });

  it("update refuses self-links and removing a blocker that is not there", () => {
    store.create({ title: "A" });
    store.create({ title: "B" });
    assert.throws(() => store.update("1", { parent: "1" }), /cannot be its own parent/);
    assert.throws(() => store.update("1", { addBlockedBy: ["1"] }), /cannot block itself/);
    assert.throws(() => store.update("1", { removeBlockedBy: ["2"] }), /is not blocked by '2'/);
  });

  it("update can remove a blocker id that no longer names a task", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(
      join(dir, "backlog", "0001-x.md"),
      "---\ntitle: X\nstatus: open\nblocked_by: [0042]\n---\n"
    );
    store.update("1", { removeBlockedBy: ["0042"] });
    assert.deepStrictEqual(store.find("1").blockedBy, []);
  });

  it("remove-blocked-by drops every stored form of the same id", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    store.create({ title: "Blocker" });
    writeFileSync(
      join(dir, "backlog", "0002-x.md"),
      "---\ntitle: X\nstatus: open\nblocked_by: [0001, '1', 0003]\n---\n"
    );
    store.update("2", { removeBlockedBy: ["1"] });
    assert.deepStrictEqual(store.find("2").blockedBy, ["0003"]);
  });

  it("orders sequential ids before ULIDs (strategy switched mid-vault)", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(join(dir, "backlog", "0001-map.md"), "---\ntitle: Map\n---\n");
    writeFileSync(
      join(dir, "backlog", "01HZZZZZZZZZZZZZZZZZZZZZZZ-new.md"),
      "---\ntitle: N\nparent: 0001\n---\n"
    );
    writeFileSync(join(dir, "backlog", "0002-old.md"), "---\ntitle: O\nparent: 0001\n---\n");
    assert.deepStrictEqual(
      store.children("1").map((t) => t.id),
      ["0002", "01HZZZZZZZZZZZZZZZZZZZZZZZ"]
    );
  });

  it("claim sets assignee and in-progress, and refuses a second claimant", () => {
    store.create({ title: "Work" });
    const t = store.claim("1", "ada");
    assert.equal(t.assignee, "ada");
    assert.equal(t.status, "in-progress");
    assert.throws(() => store.claim("1", "bob"), /already claimed by ada/);
    assert.equal(store.find("1").assignee, "ada");
  });

  it("claim and update refuse while another writer holds the lock, and clean up their own", () => {
    const t = store.create({ title: "Work" });
    writeFileSync(`${t.filePath}.lock`, "");
    assert.throws(() => store.claim("1", "bob"), /another process is writing/);
    assert.throws(() => store.update("1", { priority: "high" }), /another process is writing/);
    assert.equal(store.find("1").assignee, "");
    rmSync(`${t.filePath}.lock`);
    store.claim("1", "bob");
    assert.equal(existsSync(`${t.filePath}.lock`), false);
    assert.deepStrictEqual(
      store.loadAll().map((x) => x.id),
      ["0001"]
    );
  });

  it("archiveCompleted takes the task lock before moving a task", () => {
    const s = new TaskStore({ ...makeConfig(dir), autoArchive: false });
    const t = s.create({ title: "Finished" });
    s.setStatus("1", "done");
    writeFileSync(`${t.filePath}.lock`, "");
    assert.throws(() => s.archiveCompleted(), /another process is writing/);
    assert.equal(existsSync(t.filePath), true);
    rmSync(`${t.filePath}.lock`);
    assert.deepStrictEqual(
      s.archiveCompleted().map((x) => x.id),
      ["0001"]
    );
  });

  it("archiveCompleted skips a task reopened after its scan", () => {
    const s = new TaskStore({ ...makeConfig(dir), autoArchive: false });
    const t = s.create({ title: "Reopened" });
    // Stale scan says done; the file on disk is open (reopened in between).
    const realLoadAll = s.loadAll.bind(s);
    s.loadAll = (inc = false) => realLoadAll(inc).map((x) => ({ ...x, status: "done" }));
    assert.deepStrictEqual(s.archiveCompleted(), []);
    assert.equal(existsSync(t.filePath), true);
  });

  it("claim rejects an empty name", () => {
    store.create({ title: "Work" });
    assert.throws(() => store.claim("1", "  "), /name/);
  });

  it("children returns tasks of a parent in creation order, across the archive", () => {
    store.create({ title: "Map" });
    store.create({ title: "Other" });
    store.create({ title: "Kid one", parent: "1" });
    store.create({ title: "Unrelated", parent: "2" });
    store.create({ title: "Kid two", parent: "1" });
    store.setStatus("3", "done"); // archived
    assert.deepStrictEqual(
      store.children("1").map((t) => t.id),
      ["0003", "0005"]
    );
  });

  it("frontier: open, unclaimed children whose blockers are all resolved", () => {
    store.create({ title: "Map" }); // 1
    store.create({ title: "Step a", parent: "1" }); // 2: no blockers → frontier
    store.create({ title: "Step b", parent: "1", blockedBy: ["2"] }); // 3: blocked by open 2
    store.create({ title: "Step c", parent: "1", blockedBy: ["3"] }); // 4: chain behind 3
    store.create({ title: "Prereq", parent: "1" }); // 5
    store.create({ title: "Step d", parent: "1", blockedBy: ["5"] }); // 6: blocker gets archived
    store.create({ title: "Step e", parent: "1" }); // 7: claimed → excluded
    store.setStatus("5", "done");
    store.claim("7", "ada");
    assert.deepStrictEqual(
      store.frontier("1").map((t) => t.id),
      ["0002", "0006"]
    );
    store.setStatus("2", "done");
    assert.deepStrictEqual(
      store.frontier("1").map((t) => t.id),
      ["0003", "0006"]
    );
  });

  it("frontier treats a blocker id that names no task as unresolved", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    store.create({ title: "Map" });
    writeFileSync(
      join(dir, "backlog", "0002-x.md"),
      "---\ntitle: X\nstatus: open\nparent: 0001\nblocked_by: [0099]\n---\n"
    );
    assert.deepStrictEqual(store.frontier("1"), []);
  });

  it("frontier counts a done-but-unarchived blocker as resolved", () => {
    const s = new TaskStore({ ...makeConfig(dir), autoArchive: false });
    s.create({ title: "Map" });
    s.create({ title: "Blocker", parent: "1" });
    s.create({ title: "Blocked", parent: "1", blockedBy: ["2"] });
    s.setStatus("2", "wont-do");
    assert.deepStrictEqual(
      s.frontier("1").map((t) => t.id),
      ["0003"]
    );
  });

  it("orders numeric ids numerically past the pad width", () => {
    mkdirSync(join(dir, "backlog"), { recursive: true });
    writeFileSync(join(dir, "backlog", "0001-map.md"), "---\ntitle: Map\n---\n");
    writeFileSync(join(dir, "backlog", "10000-late.md"), "---\ntitle: L\nparent: 0001\n---\n");
    writeFileSync(join(dir, "backlog", "9999-early.md"), "---\ntitle: E\nparent: '1'\n---\n");
    assert.deepStrictEqual(
      store.children("1").map((t) => t.id),
      ["9999", "10000"]
    );
  });
});

describe("TaskStore.create — timestamp id uniqueness", () => {
  it("two tasks created in the same second get different ids", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-ts-"));
    const store = new TaskStore({ ...makeConfig(dir), idStrategy: "timestamp" });
    const a = store.create({ title: "Alpha" });
    const b = store.create({ title: "Beta" });
    assert.notEqual(a.id, b.id);
    assert.equal(store.find(a.id).title, "Alpha");
    assert.equal(store.find(b.id).title, "Beta");
  });
});
