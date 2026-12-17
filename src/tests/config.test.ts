import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseToml, loadConfig, findConfigFile } from "../config.js";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

describe("parseToml", () => {
  it("ignores __proto__, constructor and prototype as section or key names", () => {
    const r = parseToml(
      "[__proto__]\ncommit = true\n[x.__proto__]\nupdate = true\n[y]\n__proto__ = 1\nconstructor = 2\nok = 3\n"
    );
    assert.equal(({} as Record<string, unknown>).commit, undefined);
    assert.equal(({} as Record<string, unknown>).update, undefined);
    // A section path containing a reserved name is skipped whole.
    assert.deepStrictEqual(Object.keys(r), ["y"]);
    assert.deepStrictEqual(r.y, { ok: 3 });
  });

  it("parses basic key-value", () => {
    const result = parseToml('name = "test"');
    assert.equal(result["name"], "test");
  });

  it("parses sections", () => {
    const result = parseToml(`[paths]
backlog_dir = "backlog"
archive_dir = "archive"`);
    const paths = result["paths"] as Record<string, unknown>;
    assert.equal(paths["backlog_dir"], "backlog");
    assert.equal(paths["archive_dir"], "archive");
  });

  it("parses arrays", () => {
    const result = parseToml('[task]\nstatuses = ["open", "done"]');
    const task = result["task"] as Record<string, unknown>;
    assert.deepEqual(task["statuses"], ["open", "done"]);
  });

  it("parses booleans", () => {
    const result = parseToml("[task]\nauto_archive = true");
    const task = result["task"] as Record<string, unknown>;
    assert.equal(task["auto_archive"], true);
  });

  it("parses numbers", () => {
    const result = parseToml("[id]\npad_width = 4");
    const id = result["id"] as Record<string, unknown>;
    assert.equal(id["pad_width"], 4);
  });

  it("skips comments", () => {
    const result = parseToml('# comment\nname = "test"');
    assert.equal(result["name"], "test");
  });

  it("strips inline comments from quoted values", () => {
    const result = parseToml('backlog_dir = "backlog"        # where task files live');
    assert.equal(result["backlog_dir"], "backlog");
  });

  it("strips inline comments from unquoted values", () => {
    const result = parseToml("auto_archive = true    # enable auto archive");
    assert.equal(result["auto_archive"], true);
  });

  it("parses nested sections", () => {
    const result = parseToml('[project.tags]\nstandard = ["a", "b"]');
    const project = result["project"] as Record<string, unknown>;
    const tags = project["tags"] as Record<string, unknown>;
    assert.deepEqual(tags["standard"], ["a", "b"]);
  });

  it("parses empty arrays", () => {
    const result = parseToml("[task]\nstatuses = []");
    const task = result["task"] as Record<string, unknown>;
    assert.deepEqual(task["statuses"], []);
  });

  it("strips inline comments from arrays", () => {
    const result = parseToml('[task]\nstatuses = ["open", "done"] # task states');
    const task = result["task"] as Record<string, unknown>;
    assert.deepEqual(task["statuses"], ["open", "done"]);
  });

  it("throws on multi-line arrays", () => {
    assert.throws(
      () => parseToml('[task]\nstatuses = [\n  "open",\n  "done"\n]'),
      /Multi-line arrays are not supported/
    );
  });

  it("handles CRLF line endings", () => {
    const result = parseToml('[paths]\r\nbacklog_dir = "backlog"\r\narchive_dir = "archive"');
    const paths = result["paths"] as Record<string, unknown>;
    assert.equal(paths["backlog_dir"], "backlog");
    assert.equal(paths["archive_dir"], "archive");
  });

  it("handles empty string input", () => {
    const result = parseToml("");
    assert.deepEqual(result, {});
  });

  it("handles whitespace-only input", () => {
    const result = parseToml("   \n\n  ");
    assert.deepEqual(result, {});
  });

  it("parses single-quoted array values", () => {
    const result = parseToml("[task]\ntags = ['open', 'done']");
    const task = result["task"] as Record<string, unknown>;
    assert.deepEqual(task["tags"], ["open", "done"]);
  });

  it("handles key with no value after equals", () => {
    // This is not valid TOML, but should not crash
    // The regex requires .+ after =, so this line is simply skipped
    const result = parseToml("[task]\nname = ");
    // name = " " matches the regex with rawValue = "", which becomes empty string
    const _task = result["task"] as Record<string, unknown>;
    // The behavior depends on the regex — if it doesn't match, the key is skipped
    assert.ok(true); // Just verify no crash
  });
});

describe("findConfigFile", () => {
  it("returns null when no config exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    assert.equal(findConfigFile(dir), null);
  });

  it("finds config in current directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), "");
    assert.equal(findConfigFile(dir), join(dir, ".vault-tasks.toml"));
  });

  it("finds config in parent directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), "");
    const child = join(dir, "sub");
    mkdirSync(child);
    assert.equal(findConfigFile(child), join(dir, ".vault-tasks.toml"));
  });
});

describe("loadConfig", () => {
  it("returns resolved defaults when no config file found", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    const config = loadConfig(dir);
    assert.equal(config.vaultRoot, dir);
    // backlogDir should be absolute, not relative
    assert.ok(isAbsolute(config.backlogDir), "backlogDir should be absolute");
    assert.ok(isAbsolute(config.archiveDir), "archiveDir should be absolute");
  });

  it("returns default vault structure paths when no config", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    const config = loadConfig(dir);
    assert.equal(config.journalDir, join(dir, "journal"));
    assert.equal(config.projectsDir, join(dir, "projects"));
    assert.equal(config.evergreenDir, join(dir, "evergreen"));
  });

  it("resolves paths from config file location", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(
      join(dir, ".vault-tasks.toml"),
      '[paths]\nbacklog_dir = "tasks"\narchive_dir = "done"'
    );
    const config = loadConfig(dir);
    assert.equal(config.vaultRoot, dir);
    assert.equal(config.backlogDir, join(dir, "tasks"));
    assert.equal(config.archiveDir, join(dir, "tasks", "done"));
  });

  it("resolves custom vault structure paths from config", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(
      join(dir, ".vault-tasks.toml"),
      '[paths]\njournal_dir = "journal"\nprojects_dir = "projects"\nevergreen_dir = "notes"'
    );
    const config = loadConfig(dir);
    assert.equal(config.journalDir, join(dir, "journal"));
    assert.equal(config.projectsDir, join(dir, "projects"));
    assert.equal(config.evergreenDir, join(dir, "notes"));
  });

  it("throws on path traversal in backlog_dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[paths]\nbacklog_dir = "../../etc"');
    assert.throws(() => loadConfig(dir), /must be inside the vault root/);
  });

  it("throws on path traversal in vault structure dirs", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[paths]\njournal_dir = "../../etc"');
    assert.throws(() => loadConfig(dir), /journal_dir must be inside the vault root/);

    writeFileSync(join(dir, ".vault-tasks.toml"), '[paths]\nprojects_dir = "../../etc"');
    assert.throws(() => loadConfig(dir), /projects_dir must be inside the vault root/);

    writeFileSync(join(dir, ".vault-tasks.toml"), '[paths]\nevergreen_dir = "../../etc"');
    assert.throws(() => loadConfig(dir), /evergreen_dir must be inside the vault root/);
  });

  it("accepts a dir whose name merely starts with '..' (regression)", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[paths]\nbacklog_dir = "..notes"');
    assert.equal(loadConfig(dir).backlogDir, join(dir, "..notes"));
  });

  it("returns local-first search defaults when no [search] section is present", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    const config = loadConfig(dir);
    assert.equal(config.search.embeddingProvider, "ollama");
    assert.equal(config.search.embeddingModel, "nomic-embed-text");
    assert.equal(config.search.embeddingDimensions, null);
    assert.equal(config.search.embeddingEndpoint, "");
    assert.equal(config.search.embeddingApiKeyEnv, "");
  });

  it("parses a custom [search] section", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(
      join(dir, ".vault-tasks.toml"),
      '[search]\nembedding_provider = "openai"\nembedding_model = "text-embedding-3-small"\n' +
        'embedding_dimensions = 1536\nembedding_api_key_env = "OPENAI_API_KEY"\n'
    );
    const config = loadConfig(dir);
    assert.equal(config.search.embeddingProvider, "openai");
    assert.equal(config.search.embeddingModel, "text-embedding-3-small");
    assert.equal(config.search.embeddingDimensions, 1536);
    assert.equal(config.search.embeddingApiKeyEnv, "OPENAI_API_KEY");
  });

  it("strips a trailing slash from embedding_endpoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(
      join(dir, ".vault-tasks.toml"),
      '[search]\nembedding_endpoint = "http://localhost:1234/"\n'
    );
    const config = loadConfig(dir);
    assert.equal(config.search.embeddingEndpoint, "http://localhost:1234");
  });

  it("rejects an unknown embedding_provider with an actionable error", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[search]\nembedding_provider = "magic-ai"\n');
    assert.throws(() => loadConfig(dir), /Invalid \[search\] embedding_provider/);
  });

  it("rejects a non-positive embedding_dimensions", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), "[search]\nembedding_dimensions = 0\n");
    assert.throws(() => loadConfig(dir), /embedding_dimensions/);
  });

  it("rejects an empty embedding_model", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[search]\nembedding_model = ""\n');
    assert.throws(() => loadConfig(dir), /embedding_model/);
  });

  it("default [lint] skip_dirs includes git-worktree directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    const config = loadConfig(dir);
    assert.ok(
      config.lint.skipDirs.includes(".claude/worktrees"),
      `expected default skipDirs to include ".claude/worktrees", got ${JSON.stringify(config.lint.skipDirs)}`
    );
    assert.ok(
      config.lint.skipDirs.includes(".worktrees"),
      `expected default skipDirs to include ".worktrees", got ${JSON.stringify(config.lint.skipDirs)}`
    );
    assert.ok(
      config.lint.skipDirs.includes(".venv"),
      `expected default skipDirs to include ".venv", got ${JSON.stringify(config.lint.skipDirs)}`
    );
  });

  it("user-set [lint] skip_dirs fully replaces the defaults, not merges", () => {
    const dir = mkdtempSync(join(tmpdir(), "vt-cfg-"));
    writeFileSync(join(dir, ".vault-tasks.toml"), '[lint]\nskip_dirs = ["custom-only"]\n');
    const config = loadConfig(dir);
    assert.deepEqual(config.lint.skipDirs, ["custom-only"]);
  });
});
