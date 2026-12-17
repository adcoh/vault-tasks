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
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Config } from "./config.js";
import { formatId, getNextId } from "./counter.js";
import { parseFrontmatter, writeFrontmatter } from "./frontmatter.js";
import { slugify } from "./slugify.js";
import type { CreateTaskOpts, Task } from "./task.js";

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

// Strict ID prefix for a task filename. Matches:
//   - Canonical ULID (26-char Crockford base32, no I/L/O/U)
//   - Numeric prefix (sequential or 14-digit timestamp)
// The `.md` suffix check is the caller's responsibility.
//
// Keeping this strict means non-task files (README.md, notes-about-x.md, etc.)
// sitting in the backlog or archive directory don't silently get picked up by
// listing, searching, ID lookup, or dedupe.
const TASK_ID_RE = /^(\d+|[0-9A-HJKMNP-TV-Z]{26})-[^/]*\.md$/i;

/** Return the ID prefix of a task filename, or null if it doesn't look like a task. */
export function parseTaskIdFromFilename(name: string): string | null {
  const m = name.match(TASK_ID_RE);
  return m ? m[1] : null;
}

/**
 * Comparison key for a stored task id: `"0042"`, `"42"` → `"42"`; ULIDs are
 * case-insensitive. Lets a hand-written `parent: 42` match task `0042`.
 */
export function taskIdKey(id: string): string {
  return /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, "") : id.toUpperCase();
}

/**
 * Creation order: numeric ids by value (past the pad width), ULIDs lexically,
 * numeric before ULID (a vault that switches strategy moves sequential → ulid).
 */
export function compareTaskIds(a: string, b: string): number {
  const ka = taskIdKey(a);
  const kb = taskIdKey(b);
  const na = /^\d+$/.test(ka);
  const nb = /^\d+$/.test(kb);
  if (na !== nb) return na ? -1 : 1;
  if (na && ka.length !== kb.length) return ka.length - kb.length;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** A frontmatter value as a string list: a scalar becomes a one-item list. */
function toList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw) return [raw];
  return [];
}

/** True if an identifier is a plausible ULID prefix (canonical Crockford, >= 4 chars). */
function looksLikeUlidPrefix(s: string): boolean {
  return s.length >= 4 && /^[0-9A-HJKMNP-TV-Z]+$/i.test(s) && !/^\d+$/.test(s);
}

function fileToTask(filePath: string, text: string): Task {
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

/** Fields `TaskStore#update` can change. */
export interface UpdateFields {
  status?: string;
  priority?: string;
  tags?: string[];
  parent?: string;
  addBlockedBy?: string[];
  removeBlockedBy?: string[];
  assignee?: string;
}

/** Block until the wall clock reaches the next whole second. */
function sleepUntilNextSecond(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1005 - (Date.now() % 1000));
}

export class TaskStore {
  constructor(public readonly config: Config) {}

  private ensureBacklogDir(): void {
    mkdirSync(this.config.backlogDir, { recursive: true });
  }

  private ensureArchiveDir(): void {
    mkdirSync(this.config.archiveDir, { recursive: true });
  }

  private listMdFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => parseTaskIdFromFilename(f) !== null)
      .sort()
      .map((f) => join(dir, f));
  }

  create(opts: CreateTaskOpts): Task {
    this.ensureBacklogDir();

    const title = opts.title;
    const priority = opts.priority ?? this.config.defaultPriority;
    const tags = opts.tags ?? [];
    const source = opts.source ?? "";
    const body = opts.body ?? `# ${title}\n\n`;

    if (!this.config.priorities.includes(priority)) {
      throw new Error(`Invalid priority: ${priority}. Use: ${this.config.priorities.join(", ")}`);
    }

    const parent = opts.parent === undefined ? "" : this.resolveId(opts.parent);
    const blockedBy: string[] = [];
    for (const ref of opts.blockedBy ?? []) {
      const id = this.resolveId(ref);
      if (!blockedBy.includes(id)) blockedBy.push(id);
    }

    const today = new Date().toISOString().slice(0, 10);

    // Retry ID allocation on collision (concurrent task creation)
    const maxRetries = 3;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const id = getNextId(this.config);
      const idStr = formatId(id, this.config);
      // A timestamp id repeats within one second; a different title means a
      // different filename, so the `wx` create below can't catch the clash.
      if (this.idInUse(idStr)) {
        sleepUntilNextSecond();
        continue;
      }
      const slug = slugify(title, this.config.slugMaxLength);
      const filename = `${idStr}-${slug}.md`;
      const filePath = join(this.config.backlogDir, filename);

      const task: Task = {
        id: idStr,
        title,
        status: this.config.defaultStatus,
        priority,
        tags,
        created: today,
        source,
        parent,
        blockedBy,
        assignee: "",
        body,
        filePath,
        slug: `${idStr}-${slug}`,
        extraMeta: {},
      };

      // Exclusive create — fails if file already exists (ID collision)
      try {
        const fd = openSync(filePath, "wx");
        writeFileSync(fd, taskToMarkdown(task), "utf-8");
        closeSync(fd);
        return task;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          continue; // ID collision, retry with next ID
        }
        throw err;
      }
    }

    throw new Error("Failed to allocate unique task ID after retries");
  }

  /** True if a task file in the backlog or archive already uses this id. */
  private idInUse(idStr: string): boolean {
    const prefix = `${idStr}-`.toUpperCase();
    return [this.config.backlogDir, this.config.archiveDir].some((dir) =>
      this.listMdFiles(dir).some((f) => basename(f).toUpperCase().startsWith(prefix))
    );
  }

  loadAll(includeArchived = false): Task[] {
    this.ensureBacklogDir();
    const files = this.listMdFiles(this.config.backlogDir);
    const tasks = files.map((f) => fileToTask(f, readFileSync(f, "utf-8")));

    if (includeArchived) {
      const archived = this.listMdFiles(this.config.archiveDir);
      tasks.push(...archived.map((f) => fileToTask(f, readFileSync(f, "utf-8"))));
    }

    return tasks;
  }

  /**
   * Load at most `limit` tasks, preferring the most recent. Filenames are
   * time-sortable (ULID timestamp prefix or monotonic sequential ID), so
   * alphabetic sort approximates chronological order.
   *
   * Used to bound O(N) dedupe scans on mature vaults. Pass `limit = 0` to
   * disable the cap (equivalent to `loadAll(includeArchived)`).
   */
  loadRecent(limit: number, includeArchived = false): Task[] {
    this.ensureBacklogDir();
    const paths: string[] = [...this.listMdFiles(this.config.backlogDir)];
    if (includeArchived) {
      paths.push(...this.listMdFiles(this.config.archiveDir));
    }
    paths.sort();
    const slice = limit > 0 ? paths.slice(-limit) : paths;
    return slice.map((f) => fileToTask(f, readFileSync(f, "utf-8")));
  }

  private matchInDir(identifier: string, dir: string): Task | null {
    const files = this.listMdFiles(dir);

    const ambiguous = (matches: string[]): Error => {
      const names = matches.map((m) => basename(m));
      return new Error(
        `Ambiguous match for '${identifier}' — ${matches.length} candidates:\n` +
          `${names.map((n) => `  ${n}`).join("\n")}\n` +
          `Use more characters of the ID, or the full filename stem.`
      );
    };

    // 1. Purely-digit identifiers take the numeric branch exclusively. This
    //    prevents a short string like "01" (parseInt = 1, not a valid numeric
    //    match) from silently falling through to the ULID-prefix branch and
    //    returning an arbitrary ULID task whose ID happens to start with "01"
    //    (which is true for virtually every ULID from 2016–2039).
    if (/^\d+$/.test(identifier)) {
      const numId = parseInt(identifier, 10);
      if (Number.isSafeInteger(numId)) {
        // Accept the identifier as typed (e.g. "0001-*") and also zero-padded
        // to padWidth (so "1" finds "0001-*" with padWidth=4).
        const candidatePrefixes = new Set<string>([
          `${identifier}-`,
          `${String(numId).padStart(this.config.padWidth, "0")}-`,
        ]);
        const numericMatches = files.filter((f) => {
          const name = basename(f);
          for (const p of candidatePrefixes) {
            if (name.startsWith(p)) return true;
          }
          return false;
        });
        if (numericMatches.length === 1) {
          return fileToTask(numericMatches[0], readFileSync(numericMatches[0], "utf-8"));
        }
        if (numericMatches.length > 1) {
          throw ambiguous(numericMatches);
        }
      }
      // Deliberately do NOT fall through to the ULID-prefix branch: a digit-only
      // identifier is unambiguously a numeric ID request, and silently matching
      // a ULID that happens to share the same digit prefix would be a data bug.
      return null;
    }

    // 2. ULID prefix match (case-insensitive). Requires at least 4 characters
    //    of canonical Crockford base32 to avoid trivial collisions.
    if (looksLikeUlidPrefix(identifier)) {
      const upperIdent = identifier.toUpperCase();
      const prefixMatches = files.filter((f) => {
        const fileId = parseTaskIdFromFilename(basename(f));
        return fileId?.toUpperCase().startsWith(upperIdent);
      });
      if (prefixMatches.length === 1) {
        return fileToTask(prefixMatches[0], readFileSync(prefixMatches[0], "utf-8"));
      }
      if (prefixMatches.length > 1) {
        throw ambiguous(prefixMatches);
      }
    }

    // 3. Substring match on filename stem.
    const query = identifier.toLowerCase();
    const matches = files.filter((f) => {
      const name = basename(f).replace(/\.md$/, "");
      return name.toLowerCase().includes(query);
    });

    if (matches.length === 1) {
      return fileToTask(matches[0], readFileSync(matches[0], "utf-8"));
    }
    if (matches.length > 1) {
      throw ambiguous(matches);
    }

    return null;
  }

  find(identifier: string): Task {
    this.ensureBacklogDir();

    // Search backlog first
    const backlogMatch = this.matchInDir(identifier, this.config.backlogDir);
    if (backlogMatch) {
      return backlogMatch;
    }

    // Fallback: search archive
    const archiveMatch = this.matchInDir(identifier, this.config.archiveDir);
    if (archiveMatch) {
      throw new Error(
        `Task '${identifier}' is archived (in archive/). To modify it, move it back to backlog first.`
      );
    }

    throw new Error(`No task matching '${identifier}'`);
  }

  /**
   * Like `find()`, but returns archived tasks instead of throwing. Use only
   * for read-only operations (search, similarity lookup) where surfacing an
   * archived task is the correct answer rather than a guardrail violation.
   */
  findIncludingArchive(identifier: string): Task {
    this.ensureBacklogDir();
    const backlogMatch = this.matchInDir(identifier, this.config.backlogDir);
    if (backlogMatch) return backlogMatch;
    const archiveMatch = this.matchInDir(identifier, this.config.archiveDir);
    if (archiveMatch) return archiveMatch;
    throw new Error(`No task matching '${identifier}'`);
  }

  /** Canonical id of the task a ref names, in the backlog or the archive. */
  private resolveId(ref: string): string {
    if (!ref.trim()) throw new Error("Pass a task id (e.g. 0042); got an empty one.");
    return this.findIncludingArchive(ref).id;
  }

  /** Closed = status is an archive status (done, wont-do) or the file is in the archive. */
  isClosed(task: Task): boolean {
    return (
      this.config.archiveStatuses.includes(task.status) ||
      resolve(dirname(task.filePath)) === resolve(this.config.archiveDir)
    );
  }

  /** Children of `parent` among `all`, in creation order. */
  private childrenIn(parentId: string, all: Task[]): Task[] {
    const key = taskIdKey(parentId);
    return all
      .filter((t) => t.parent !== "" && taskIdKey(t.parent) === key)
      .sort((a, b) => compareTaskIds(a.id, b.id));
  }

  /** Tasks whose `parent` is the task `identifier` names, archive included, in creation order. */
  children(identifier: string): Task[] {
    return this.childrenIn(this.resolveId(identifier), this.loadAll(true));
  }

  /**
   * The children of `identifier` that can start now: status `open`, no
   * assignee, and every `blocked_by` id names a closed task. An id that
   * names no task counts as unresolved (`vt lint` reports it).
   */
  frontier(identifier: string): Task[] {
    const all = this.loadAll(true);
    const byKey = new Map<string, Task>();
    for (const t of all) if (!byKey.has(taskIdKey(t.id))) byKey.set(taskIdKey(t.id), t);
    return this.childrenIn(this.resolveId(identifier), all).filter(
      (t) =>
        t.status === "open" &&
        t.assignee === "" &&
        !this.isClosed(t) &&
        t.blockedBy.every((ref) => {
          const b = byKey.get(taskIdKey(ref));
          return b !== undefined && this.isClosed(b);
        })
    );
  }

  /** A task's children and blockers; a blocker id that names no task has `task: null`. */
  links(task: Task): { children: Task[]; blockers: Array<{ id: string; task: Task | null }> } {
    const all = this.loadAll(true);
    const byKey = new Map<string, Task>();
    for (const t of all) if (!byKey.has(taskIdKey(t.id))) byKey.set(taskIdKey(t.id), t);
    return {
      children: this.childrenIn(task.id, all),
      blockers: task.blockedBy.map((id) => ({ id, task: byKey.get(taskIdKey(id)) ?? null })),
    };
  }

  /**
   * Claim a task: set `assignee` and status `in-progress`. Claiming again
   * under the same name is a no-op; another name is refused.
   */
  claim(identifier: string, name: string): Task {
    const who = name.trim();
    if (!who) throw new Error("Pass a claimant name with --as <name>; got an empty one.");
    return this.withLock(identifier, () => {
      const task = this.find(identifier); // re-read under the lock
      if (task.assignee === who) return task;
      if (task.assignee !== "") {
        throw new Error(
          `Task '${task.id}' is already claimed by ${task.assignee}; pick another (vt list --frontier <parent>).`
        );
      }
      if (this.isClosed(task)) {
        throw new Error(
          `Task '${task.id}' is ${task.status}; reopen it with vt edit ${task.id} --status open before claiming.`
        );
      }
      return this.updateLocked(task.id, { status: "in-progress", assignee: who });
    });
  }

  /**
   * Run a task's read-modify-write under an exclusive `<file>.md.lock`, so two
   * writers (two claims, or a claim and an edit) can't overwrite each other.
   * The lock file never matches the task filename pattern, so it is never listed.
   */
  private withLock<T>(identifier: string, fn: () => T): T {
    const lock = `${this.find(identifier).filePath}.lock`;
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
    try {
      return fn();
    } finally {
      closeSync(fd);
      rmSync(lock, { force: true });
    }
  }

  setStatus(identifier: string, newStatus: string): Task {
    return this.update(identifier, { status: newStatus });
  }

  update(identifier: string, fields: UpdateFields): Task {
    return this.withLock(identifier, () => this.updateLocked(identifier, fields));
  }

  /** `update` body; the caller holds the task's lock. */
  private updateLocked(identifier: string, fields: UpdateFields): Task {
    const task = this.find(identifier);
    const self = taskIdKey(task.id);

    if (fields.parent !== undefined) {
      const parent = this.resolveId(fields.parent);
      if (taskIdKey(parent) === self) {
        throw new Error(`Pass a different --parent; task '${task.id}' cannot be its own parent.`);
      }
      task.parent = parent;
    }

    for (const ref of fields.addBlockedBy ?? []) {
      const id = this.resolveId(ref);
      if (taskIdKey(id) === self) {
        throw new Error(
          `Pass a different --add-blocked-by; task '${task.id}' cannot block itself.`
        );
      }
      if (!task.blockedBy.some((b) => taskIdKey(b) === taskIdKey(id))) task.blockedBy.push(id);
    }

    for (const ref of fields.removeBlockedBy ?? []) {
      // Match the stored id first, so an id that names no task can still be removed.
      let key = taskIdKey(ref);
      if (!task.blockedBy.some((b) => taskIdKey(b) === key)) key = taskIdKey(this.resolveId(ref));
      const kept = task.blockedBy.filter((b) => taskIdKey(b) !== key);
      if (kept.length === task.blockedBy.length) {
        throw new Error(
          `Check the id with vt show ${task.id}; task '${task.id}' is not blocked by '${ref}'.`
        );
      }
      task.blockedBy = kept; // drops duplicates like [0042, 42] together
    }

    if (fields.assignee !== undefined) {
      task.assignee = fields.assignee;
    }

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

    if (fields.tags !== undefined) {
      task.tags = fields.tags;
    }

    writeFileSync(task.filePath, taskToMarkdown(task), "utf-8");

    if (
      this.config.autoArchive &&
      fields.status !== undefined &&
      this.config.archiveStatuses.includes(fields.status)
    ) {
      this.archiveTask(task);
    }

    return task;
  }

  search(keyword: string, includeArchived = false): Task[] {
    const tasks = this.loadAll(includeArchived);
    const query = keyword.toLowerCase();

    return tasks.filter((t) => {
      if (t.title.toLowerCase().includes(query)) return true;
      if (t.body.toLowerCase().includes(query)) return true;
      for (const tag of t.tags) {
        if (tag.toLowerCase().includes(query)) return true;
      }
      return false;
    });
  }

  stale(days = 14): Array<{ task: Task; ageDays: number }> {
    const tasks = this.loadAll();
    const today = new Date();

    const openTasks = tasks.filter((t) => t.status === "open");

    // Find the earliest created date among candidates to scope a single git log
    const candidates: Array<{ task: Task; ageDays: number }> = [];
    let earliestDate = "";

    for (const task of openTasks) {
      if (!task.created || !/^\d{4}-\d{2}-\d{2}/.test(task.created)) continue;
      const created = new Date(task.created);
      const age = Math.floor((today.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));
      if (age < days) continue;
      candidates.push({ task, ageDays: age });
      if (!earliestDate || task.created < earliestDate) {
        earliestDate = task.created;
      }
    }

    if (candidates.length === 0) return [];

    // Fetch git log once, search in-process instead of spawning per-word
    let gitLog = "";
    try {
      gitLog = execFileSync(
        "git",
        ["log", `--since=${earliestDate}`, "--all", "--name-only", "--oneline"],
        {
          cwd: this.config.vaultRoot,
          encoding: "utf-8",
          timeout: 15000,
          stdio: ["pipe", "pipe", "pipe"],
        }
      ).toLowerCase();
    } catch {
      // git not available — treat all candidates as stale
      candidates.sort((a, b) => b.ageDays - a.ageDays);
      return candidates;
    }

    const results: Array<{ task: Task; ageDays: number }> = [];

    for (const { task, ageDays } of candidates) {
      const slug = basename(task.filePath).replace(/\.md$/, "").toLowerCase();
      const hasActivity = gitLog.includes(slug);
      if (!hasActivity) {
        results.push({ task, ageDays });
      }
    }

    results.sort((a, b) => b.ageDays - a.ageDays);
    return results;
  }

  archiveCompleted(): Task[] {
    const tasks = this.loadAll();
    const toArchive = tasks.filter((t) => this.config.archiveStatuses.includes(t.status));

    if (toArchive.length === 0) return [];
    this.ensureArchiveDir();

    const archived: Task[] = [];
    for (const { id } of toArchive) {
      // Re-check under the lock: an edit may have reopened it since loadAll.
      this.withLock(id, () => {
        const task = this.find(id);
        if (!this.config.archiveStatuses.includes(task.status)) return;
        this.archiveTask(task);
        archived.push(task);
      });
    }
    return archived;
  }

  allTags(): Map<string, number> {
    const tasks = this.loadAll();
    const counts = new Map<string, number>();

    for (const task of tasks) {
      for (const tag of task.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }

    return counts;
  }

  private archiveTask(task: Task): void {
    this.ensureArchiveDir();
    const name = basename(task.filePath);
    const dest = join(this.config.archiveDir, name);
    if (existsSync(dest)) {
      throw new Error(
        `Archive destination already exists: ${name}. Resolve the conflict manually.`
      );
    }
    renameSync(task.filePath, dest);
    task.filePath = dest;
  }

  /** Relative path from vault root, for display. */
  relativePath(filePath: string): string {
    return relative(this.config.vaultRoot, filePath);
  }
}
