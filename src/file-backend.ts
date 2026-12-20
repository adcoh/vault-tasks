import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { TaskBackend } from "./backend.js";
import type { Config } from "./config.js";
import { formatId, getNextId } from "./counter.js";
import { parseFrontmatter, writeFrontmatter } from "./frontmatter.js";
import { slugify } from "./slugify.js";
import type { UpdateFields } from "./store.js";
import type { CreateTaskOpts, Task } from "./task.js";
import { parseTaskIdFromFilename, taskIdKey } from "./task-id.js";

const KNOWN_META_KEYS = new Set([
  "title",
  "status",
  "priority",
  "tags",
  "created",
  "source",
  "parent",
  "blocked_by",
  "assignee",
]);

/** A frontmatter value as a string list: a scalar becomes a one-item list. */
function toList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw) return [raw];
  return [];
}

export function fileToTask(filePath: string, text: string): Task {
  const { meta, body } = parseFrontmatter(text);
  const name = basename(filePath);
  const stem = name.replace(/\.md$/, "");
  const id = parseTaskIdFromFilename(name);

  const extraMeta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!KNOWN_META_KEYS.has(k)) {
      extraMeta[k] = v;
    }
  }

  return {
    id: id ?? "",
    title: String(meta["title"] ?? "") || stem,
    status: String(meta["status"] ?? "") || "open",
    priority: String(meta["priority"] ?? "") || "medium",
    tags: toList(meta["tags"]),
    created: String(meta["created"] ?? "") || "",
    source: String(meta["source"] ?? "") || "",
    parent: String(meta["parent"] ?? ""),
    blockedBy: toList(meta["blocked_by"]),
    assignee: String(meta["assignee"] ?? ""),
    body,
    filePath,
    slug: stem,
    extraMeta,
  };
}

function taskToMarkdown(task: Task): string {
  // Known keys first, extras LAST. Spreading `extraMeta` first would drift
  // unknown frontmatter fields (e.g. `oncall_fix_kind`, custom Obsidian
  // properties) to the TOP of the frontmatter block on every save, churning
  // git diffs without changing data. `fileToTask` filters out known keys
  // before populating `extraMeta`, so there's no clobber risk from doing
  // the spread last.
  const meta: Record<string, unknown> = {
    title: task.title,
    status: task.status,
    priority: task.priority,
    tags: task.tags,
    created: task.created,
    source: task.source,
    // Optional link fields: omitted when empty so unlinked files don't churn.
    parent: task.parent || undefined,
    blocked_by: task.blockedBy.length > 0 ? task.blockedBy : undefined,
    assignee: task.assignee || undefined,
    ...task.extraMeta,
  };
  return writeFrontmatter(meta, task.body);
}

/**
 * Create `path` exclusively (`wx`) with `text`. Throws the fs `EEXIST` if it
 * exists; a failed write removes the half-written file so a retry can succeed.
 */
export function writeNewFile(path: string, text: string): void {
  const fd = openSync(path, "wx");
  try {
    writeFileSync(fd, text, "utf-8");
  } catch (err) {
    // Each cleanup step runs even if the one before fails; the write error is the one to report.
    try {
      closeSync(fd);
    } catch {}
    try {
      unlinkSync(path);
    } catch {}
    throw err;
  }
  closeSync(fd);
}

/** git args for the activity log since `since`; throws unless `since` is a bare date (it lands in argv). */
export function gitLogArgs(since: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    throw new Error(`Pass since as YYYY-MM-DD; got '${since}'.`);
  }
  return ["log", `--since=${since}`, "--all", "--name-only", "--oneline"];
}

/** Which of `slugs` a lower-cased git log names. */
export function slugsIn(gitLog: string, slugs: string[]): Set<string> {
  return new Set(slugs.filter((s) => gitLog.includes(s.toLowerCase())));
}

/** Close and remove a lock file; a failed close can't stop the removal or mask `fn`'s error. */
function releaseLock(fd: number, lock: string): void {
  try {
    closeSync(fd);
  } catch {
    // The lock is empty; a failed close loses nothing.
  }
  rmSync(lock, { force: true });
}

/** Run `fn`, then release the lock; if `fn` throws, its error is the one reported. */
function holding<T>(fd: number, lock: string, fn: () => T): T {
  let result: T;
  try {
    result = fn();
  } catch (err) {
    try {
      releaseLock(fd, lock);
    } catch {
      // A lock left behind is named by the next writer's error; keep fn's.
    }
    throw err;
  }
  releaseLock(fd, lock);
  return result;
}

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Block until the wall clock reaches the next whole second. */
function sleepUntilNextSecond(): void {
  sleepMs(1005 - (Date.now() % 1000));
}

/** Tasks as markdown files under the backlog dir, closed ones moved to the archive dir. */
export class FileTaskBackend implements TaskBackend {
  constructor(private readonly config: Config) {}

  private listMdFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => parseTaskIdFromFilename(f) !== null)
      .sort()
      .map((f) => join(dir, f));
  }

  list(includeArchived: boolean): Task[] {
    mkdirSync(this.config.backlogDir, { recursive: true });
    const files = this.listMdFiles(this.config.backlogDir);
    if (includeArchived) files.push(...this.listMdFiles(this.config.archiveDir));
    return files.map((f) => fileToTask(f, readFileSync(f, "utf-8")));
  }

  isArchived(task: Task): boolean {
    return resolve(dirname(task.filePath)) === resolve(this.config.archiveDir);
  }

  raw(task: Task): string {
    return readFileSync(task.filePath, "utf-8");
  }

  create(opts: CreateTaskOpts): Task {
    mkdirSync(this.config.backlogDir, { recursive: true });
    const title = opts.title;
    const priority = opts.priority ?? this.config.defaultPriority;
    if (!this.config.priorities.includes(priority)) {
      throw new Error(`Invalid priority: ${priority}. Use: ${this.config.priorities.join(", ")}`);
    }
    const today = new Date().toISOString().slice(0, 10);

    // Retry ID allocation on collision (concurrent task creation)
    const maxRetries = 3;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const idStr = formatId(getNextId(this.config), this.config);
      const made = this.reserveId(idStr, () => this.createAs(idStr, title, priority, today, opts));
      if (made === "busy") {
        sleepMs(50); // another process is creating this id; it will be taken by then
        continue;
      }
      // A timestamp id repeats within one second: wait for the next one.
      if (made === "taken") {
        if (this.config.idStrategy === "timestamp") sleepUntilNextSecond();
        continue;
      }
      return made;
    }

    throw new Error(
      "Retry vt new; another process kept taking the next id (delete stale backlog/.id-*.lock files if none is running)."
    );
  }

  /** Write task `idStr` unless a file already uses that id; called holding its reservation. */
  private createAs(
    idStr: string,
    title: string,
    priority: string,
    today: string,
    opts: CreateTaskOpts
  ): Task | "taken" {
    if (this.idInUse(idStr)) return "taken";
    const slug = slugify(title, this.config.slugMaxLength);
    const filePath = join(this.config.backlogDir, `${idStr}-${slug}.md`);

    const task: Task = {
      id: idStr,
      title,
      status: this.config.defaultStatus,
      priority,
      tags: opts.tags ?? [],
      created: today,
      source: opts.source ?? "",
      parent: opts.parent ?? "",
      blockedBy: opts.blockedBy ?? [],
      assignee: "",
      body: opts.body ?? `# ${title}\n\n`,
      filePath,
      slug: `${idStr}-${slug}`,
      extraMeta: {},
    };

    try {
      writeNewFile(filePath, taskToMarkdown(task));
      return task;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return "taken";
      throw err;
    }
  }

  /**
   * Run `fn` holding an exclusive reservation of id `id` (any stored form), so
   * checking an id is free and creating its file are one step across processes.
   * Returns "busy" without running `fn` if another process holds it.
   */
  private reserveId<T>(id: string, fn: () => T): T | "busy" {
    mkdirSync(this.config.backlogDir, { recursive: true });
    const lock = join(this.config.backlogDir, `.id-${taskIdKey(id)}.lock`);
    let fd: number;
    try {
      fd = openSync(lock, "wx");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return "busy";
      throw err;
    }
    return holding(fd, lock, fn);
  }

  /** True if a task file in the backlog or archive already uses this id, in any stored form. */
  private idInUse(idStr: string): boolean {
    const key = taskIdKey(idStr);
    return [this.config.backlogDir, this.config.archiveDir].some((dir) =>
      this.listMdFiles(dir).some(
        (f) => taskIdKey(parseTaskIdFromFilename(basename(f)) ?? "") === key
      )
    );
  }

  /**
   * The file holding task `id` (canonical) in `dir`, if any; reads only the listing.
   * Throws if two files share the id: picking one could write to the wrong task.
   */
  private fileWithId(dir: string, id: string): string | undefined {
    const key = taskIdKey(id);
    const files = this.listMdFiles(dir).filter(
      (f) => taskIdKey(parseTaskIdFromFilename(basename(f)) ?? "") === key
    );
    if (files.length > 1) {
      throw new Error(
        `Renumber all but one of ${files.map((f) => basename(f)).join(", ")}; they share id ${id}.`
      );
    }
    return files[0];
  }

  /** Task `id` (canonical) from the backlog or the archive, or null; parses only that file. */
  findById(id: string): Task | null {
    const file =
      this.fileWithId(this.config.backlogDir, id) ?? this.fileWithId(this.config.archiveDir, id);
    return file ? fileToTask(file, readFileSync(file, "utf-8")) : null;
  }

  /** The backlog task whose id is `id` (canonical), read fresh from disk. */
  private locate(id: string): Task {
    const file = this.fileWithId(this.config.backlogDir, id);
    if (file) return fileToTask(file, readFileSync(file, "utf-8"));
    if (this.fileWithId(this.config.archiveDir, id)) {
      throw new Error(
        `Task '${id}' is archived (in archive/). To modify it, move it back to backlog first.`
      );
    }
    throw new Error(`No task matching '${id}'`);
  }

  /**
   * Run task `id`'s read-modify-write under an exclusive `<file>.md.lock`, so
   * two writers (two claims, or a claim and an edit) can't overwrite each other.
   * The lock file never matches the task filename pattern, so it is never listed.
   */
  private withLock<T>(id: string, fn: (task: Task) => T): T {
    const lock = `${this.locate(id).filePath}.lock`;
    let fd: number;
    try {
      fd = openSync(lock, "wx");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(
          `Retry; another process is writing this task (delete ${basename(lock)} if none is).`
        );
      }
      throw err;
    }
    return holding(fd, lock, () => fn(this.locate(id))); // re-read under the lock
  }

  update(id: string, fields: UpdateFields): Task {
    return this.withLock(id, (task) => this.apply(task, fields));
  }

  claim(id: string, name: string): Task {
    return this.withLock(id, (task) => {
      if (task.assignee === name) return task;
      if (task.assignee !== "") {
        throw new Error(
          `Task '${task.id}' is already claimed by ${task.assignee}; pick another (vt list --frontier <parent>).`
        );
      }
      if (this.config.archiveStatuses.includes(task.status)) {
        throw new Error(
          `Task '${task.id}' is ${task.status}; reopen it with vt edit ${task.id} --status open before claiming.`
        );
      }
      return this.apply(task, { status: "in-progress", assignee: name });
    });
  }

  archive(id: string): Task | null {
    return this.withLock(id, (task) => {
      // An edit may have reopened it since the caller listed it.
      if (!this.config.archiveStatuses.includes(task.status)) return null;
      this.moveToArchive(task);
      return task;
    });
  }

  /** Write `fields` onto `task` (held under its lock). Refs in `fields` are canonical ids. */
  private apply(task: Task, fields: UpdateFields): Task {
    if (fields.parent !== undefined) task.parent = fields.parent;

    for (const id of fields.addBlockedBy ?? []) {
      if (!task.blockedBy.some((b) => taskIdKey(b) === taskIdKey(id))) task.blockedBy.push(id);
    }
    for (const id of fields.removeBlockedBy ?? []) {
      // Drops every stored form of the id, like [0042, 42], together.
      const kept = task.blockedBy.filter((b) => taskIdKey(b) !== taskIdKey(id));
      if (kept.length === task.blockedBy.length) {
        // Checked again here: another writer may have removed it since the caller looked.
        throw new Error(
          `Check the id with vt show ${task.id}; task '${task.id}' is not blocked by '${id}'.`
        );
      }
      task.blockedBy = kept;
    }

    if (fields.assignee !== undefined) task.assignee = fields.assignee;

    if (fields.status !== undefined) {
      if (!this.config.statuses.includes(fields.status)) {
        throw new Error(
          `Invalid status: ${fields.status}. Use: ${this.config.statuses.join(", ")}`
        );
      }
      task.status = fields.status;
    }

    if (fields.priority !== undefined) {
      if (!this.config.priorities.includes(fields.priority)) {
        throw new Error(
          `Invalid priority: ${fields.priority}. Use: ${this.config.priorities.join(", ")}`
        );
      }
      task.priority = fields.priority;
    }

    if (fields.tags !== undefined) task.tags = fields.tags;

    const archiving =
      this.config.autoArchive &&
      fields.status !== undefined &&
      this.config.archiveStatuses.includes(fields.status);
    // Refuse before writing, so a failed archive leaves the task as it was.
    if (archiving) this.assertArchivable(task);
    const was = archiving ? readFileSync(task.filePath, "utf-8") : "";
    writeFileSync(task.filePath, taskToMarkdown(task), "utf-8");
    if (archiving) {
      try {
        this.moveToArchive(task);
      } catch (err) {
        writeFileSync(task.filePath, was, "utf-8"); // a failed move leaves the task as it was
        throw err;
      }
    }
    return task;
  }

  private assertArchivable(task: Task): void {
    const name = basename(task.filePath);
    if (existsSync(join(this.config.archiveDir, name))) {
      throw new Error(
        `Archive destination already exists: ${name}. Resolve the conflict manually.`
      );
    }
  }

  private moveToArchive(task: Task): void {
    this.assertArchivable(task);
    mkdirSync(this.config.archiveDir, { recursive: true });
    const dest = join(this.config.archiveDir, basename(task.filePath));
    renameSync(task.filePath, dest);
    task.filePath = dest;
  }

  /** Slugs named in git history since `since`; none when git is unavailable. */
  activeSlugs(since: string, slugs: string[]): Set<string> {
    const args = gitLogArgs(since);
    let gitLog: string;
    try {
      // One git log for every candidate, searched in-process.
      gitLog = execFileSync("git", args, {
        cwd: this.config.vaultRoot,
        encoding: "utf-8",
        timeout: 15000,
        stdio: ["pipe", "pipe", "pipe"],
      }).toLowerCase();
    } catch {
      return new Set(); // git not available — every candidate counts as stale
    }
    return slugsIn(gitLog, slugs);
  }

  /**
   * Write a task file as-is (for `vt import`): exclusive, so it never replaces
   * one. Throws code `EEXIST` if the name is taken, `EIDTAKEN` if the id is.
   */
  importFile(name: string, text: string, archived: boolean): void {
    if (parseTaskIdFromFilename(name) === null || name !== basename(name) || /[\\/\0]/.test(name)) {
      throw new Error(`Pass a task file name like 0001-title.md; got '${name}'.`);
    }
    const dir = archived ? this.config.archiveDir : this.config.backlogDir;
    mkdirSync(dir, { recursive: true });
    const other = join(archived ? this.config.backlogDir : this.config.archiveDir, name);
    // Not a raw fs error (no `syscall`), so vt serve can tell it from a disk fault.
    const duplicate = () => Object.assign(new Error(`${name} already exists.`), { code: "EEXIST" });
    if (existsSync(join(dir, name)) || existsSync(other)) throw duplicate();
    const id = parseTaskIdFromFilename(name) ?? "";
    const done = this.reserveId(id, () => {
      // Two files with one id make both unreachable: every lookup is then ambiguous.
      if (this.findById(id)) {
        throw Object.assign(
          new Error(`Renumber ${name}; id ${id} already belongs to another task on the server.`),
          { code: "EIDTAKEN" }
        );
      }
      try {
        writeNewFile(join(dir, name), text);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw duplicate();
        throw err;
      }
    });
    if (done === "busy") {
      throw new Error(
        `Retry; another process is creating a task with id ${id} (delete backlog/.id-${taskIdKey(id)}.lock if none is).`
      );
    }
  }
}
