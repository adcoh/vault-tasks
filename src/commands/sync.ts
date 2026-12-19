import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { TaskBackend } from "../backend.js";
import type { Config } from "../config.js";
import { FileTaskBackend, writeNewFile } from "../file-backend.js";
import { HttpTaskBackend } from "../http-backend.js";
import { sanitizeForDisplay } from "../output.js";
import { toRelPosix } from "../paths.js";
import { backendFor, parseTaskIdFromFilename } from "../store.js";

const taskNames = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => parseTaskIdFromFilename(n) !== null)
        .sort()
    : [];

const git = (args: string[], cwd: string): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    timeout: 15000,
    stdio: ["pipe", "pipe", "pipe"],
  });

/** True if git can restore `path` as it is now: tracked, with no uncommitted change. */
export function committed(path: string, cwd: string): boolean {
  try {
    // Throws if untracked or ignored. The tag letter is lowercase for assume-unchanged
    // and S for skip-worktree: git status then hides local edits, so it can't vouch.
    const tag = git(["ls-files", "-v", "--error-unmatch", "--", path], cwd).charAt(0);
    if (tag === "S" || tag !== tag.toUpperCase()) return false;
    return git(["status", "--porcelain", "--", path], cwd).trim() === "";
  } catch {
    return false; // no git, or untracked: nothing could bring the old text back
  }
}

/**
 * Replace `path` whole with `text`, via a temp file and rename so a crash never
 * leaves it half-written, but only if it still holds `was`. False (nothing
 * changed) if someone saved it since it was read.
 */
export function replaceFile(path: string, text: string, was: string): boolean {
  const tmp = `${path}.vt-export-${process.pid}.tmp`;
  try {
    writeNewFile(tmp, text);
    // shortcut: an edit saved between this read and the rename is still lost; the
    // window is microseconds, and plain fs has no compare-and-swap to close it.
    if (readFileSync(path, "utf-8") !== was) {
      unlinkSync(tmp);
      return false;
    }
    renameSync(tmp, path);
    return true;
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw err;
  }
}

/**
 * `vt export`: write every task of a non-file backend into the local backlog
 * and archive dirs as markdown, for a git snapshot. A task the backend archived
 * is moved locally too. Local task files it lacks are listed, never deleted.
 * A local file is overwritten or moved only when git holds its current text,
 * so an uncommitted local edit is never lost.
 */
export function cmdExport(config: Config, backend: TaskBackend = backendFor(config)): void {
  if (backend instanceof FileTaskBackend) {
    throw new Error(
      'Set [backend] type = "http" in .vault-tasks.toml; vt export snapshots a remote backlog into the local files.'
    );
  }
  const rel = (path: string): string => sanitizeForDisplay(toRelPosix(path, config.vaultRoot));
  const seen = new Set<string>(); // the path each task is written to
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
    const archived = backend.isArchived(task);
    const dir = archived ? config.archiveDir : config.backlogDir;
    const here = join(dir, name);
    const there = join(archived ? config.backlogDir : config.archiveDir, name);
    seen.add(here);
    const text = backend.raw(task);
    mkdirSync(dir, { recursive: true });
    let moved = false;
    if (!existsSync(here) && existsSync(there)) {
      // Archived (or reopened) remotely: the file moves, then takes the server's text.
      if (!committed(there, config.vaultRoot)) {
        kept.push(rel(there));
        continue;
      }
      renameSync(there, here);
      moved = true;
    }
    if (!existsSync(here)) {
      writeNewFile(here, text);
      changed++;
      continue;
    }
    const was = readFileSync(here, "utf-8");
    if (was === text) {
      if (moved) changed++;
      else same++;
    } else if ((moved || committed(here, config.vaultRoot)) && replaceFile(here, text, was)) {
      changed++;
    } else {
      kept.push(rel(here));
    }
  }

  console.log(`Exported ${changed} changed task file(s); ${same} already up to date.`);
  const localOnly = [config.backlogDir, config.archiveDir].flatMap((d) =>
    taskNames(d)
      .map((n) => join(d, n))
      .filter((p) => !seen.has(p))
  );
  if (localOnly.length > 0) {
    console.log(
      `Left ${localOnly.length} local-only task file(s) as they are (vt import sends them):`
    );
    for (const p of localOnly) console.log(`  ${rel(p)}`);
  }
  if (kept.length > 0) {
    throw new Error(
      `Commit or stash these local edits, then rerun vt export; overwriting them would lose them:\n` +
        kept.map((p) => `  ${p}`).join("\n")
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
