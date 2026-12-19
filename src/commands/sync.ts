import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.js";
import { FileTaskBackend } from "../file-backend.js";
import { HttpTaskBackend } from "../http-backend.js";
import { sanitizeForDisplay } from "../output.js";
import { backendFor, parseTaskIdFromFilename } from "../store.js";

const taskNames = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => parseTaskIdFromFilename(n) !== null)
        .sort()
    : [];

/** True if git can restore `path` as it is now: tracked, with no uncommitted change. */
function committed(path: string, cwd: string): boolean {
  try {
    const out = execFileSync("git", ["status", "--porcelain", "--", path], {
      cwd,
      encoding: "utf-8",
      timeout: 15000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return out.trim() === "";
  } catch {
    return false; // no git: nothing could bring the old text back
  }
}

/**
 * `vt export`: write every task of a non-file backend into the local backlog
 * and archive dirs as markdown, for a git snapshot. A task the backend archived
 * is moved locally too. Local task files it lacks are listed, never deleted.
 * A local file is overwritten only when git holds its current text, so an
 * uncommitted local edit is never lost.
 */
export function cmdExport(config: Config): void {
  const backend = backendFor(config);
  if (backend instanceof FileTaskBackend) {
    throw new Error(
      'Set [backend] type = "http" in .vault-tasks.toml; vt export snapshots a remote backlog into the local files.'
    );
  }
  const seen = new Set<string>();
  const kept: string[] = [];
  let changed = 0;
  let same = 0;

  for (const task of backend.list(true)) {
    const name = `${task.slug}.md`;
    if (parseTaskIdFromFilename(name) === null || /[\\/\0]/.test(name)) {
      throw new Error(
        `Fix task ${sanitizeForDisplay(task.id)} on the server; its slug '${sanitizeForDisplay(task.slug)}' is not a safe file name.`
      );
    }
    seen.add(name);
    const archived = backend.isArchived(task);
    const dir = archived ? config.archiveDir : config.backlogDir;
    const here = join(dir, name);
    const there = join(archived ? config.backlogDir : config.archiveDir, name);
    const text = backend.raw(task);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(here) && existsSync(there)) renameSync(there, here); // archived (or reopened) remotely
    if (existsSync(here) && readFileSync(here, "utf-8") === text) {
      same++;
      continue;
    }
    if (existsSync(here) && !committed(here, config.vaultRoot)) {
      kept.push(name);
      continue;
    }
    writeFileSync(here, text, "utf-8");
    changed++;
  }

  console.log(`Exported ${changed} changed task file(s); ${same} already up to date.`);
  const localOnly = [config.backlogDir, config.archiveDir].flatMap((d) =>
    taskNames(d).filter((n) => !seen.has(n))
  );
  if (localOnly.length > 0) {
    console.log(
      `Left ${localOnly.length} local-only task file(s) as they are (vt import sends them):`
    );
    for (const n of localOnly) console.log(`  ${sanitizeForDisplay(n)}`);
  }
  if (kept.length > 0) {
    throw new Error(
      `Commit or stash these local edits, then rerun vt export; overwriting them would lose them:\n` +
        kept.map((n) => `  ${sanitizeForDisplay(n)}`).join("\n")
    );
  }
}

/**
 * `vt import`: send each local task file the server lacks, as-is and in its
 * dir (backlog or archive), so ids and links survive. Never overwrites.
 */
export function cmdImport(config: Config): void {
  const backend = backendFor(config);
  if (!(backend instanceof HttpTaskBackend)) {
    throw new Error(
      'Set [backend] type = "http" in .vault-tasks.toml; vt import sends local task files to vt serve.'
    );
  }
  let sent = 0;
  let skipped = 0;
  const taken: string[] = [];
  for (const [dir, archived] of [
    [config.backlogDir, false],
    [config.archiveDir, true],
  ] as const) {
    for (const name of taskNames(dir)) {
      try {
        backend.importFile(name, readFileSync(join(dir, name), "utf-8"), archived);
        sent++;
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        if (code === "EIDTAKEN") taken.push(name);
        else if (code === "EEXIST") skipped++;
        else throw err;
      }
    }
  }
  if (taken.length > 0) {
    throw new Error(
      `Renumber these files and rerun vt import (${sent} sent); their ids belong to other tasks on the server:\n` +
        taken.map((n) => `  ${sanitizeForDisplay(n)}`).join("\n")
    );
  }
  if (sent + skipped === 0) {
    throw new Error("Add task files to the local backlog first; there is nothing to import.");
  }
  console.log(
    `Imported ${sent} task file(s); ${skipped} already on the server (left as they are).`
  );
}
