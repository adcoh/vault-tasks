import { relative } from "node:path";
import type { TaskBackend } from "./backend.js";
import type { Config } from "./config.js";
import { FileTaskBackend } from "./file-backend.js";
import { HttpTaskBackend } from "./http-backend.js";
import type { CreateTaskOpts, Task } from "./task.js";
import { compareTaskIds, parseTaskIdFromFilename, taskIdKey } from "./task-id.js";

export { compareTaskIds, parseTaskIdFromFilename, taskIdKey };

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

/** True if an identifier is a plausible ULID prefix (canonical Crockford, >= 4 chars). */
function looksLikeUlidPrefix(s: string): boolean {
  return s.length >= 4 && /^[0-9A-HJKMNP-TV-Z]+$/i.test(s) && !/^\d+$/.test(s);
}

/** The backend `[backend]` in the config names. */
export function backendFor(config: Config): TaskBackend {
  return config.backend?.type === "http"
    ? new HttpTaskBackend(config, config.backend)
    : new FileTaskBackend(config);
}

/**
 * Tasks as vt sees them, over any `TaskBackend`: ref resolution, lookups,
 * links, search and the checks that need the whole set live here, once.
 */
export class TaskStore {
  readonly backend: TaskBackend;

  constructor(
    public readonly config: Config,
    backend?: TaskBackend
  ) {
    this.backend = backend ?? backendFor(config);
  }

  create(opts: CreateTaskOpts): Task {
    const parent = opts.parent === undefined ? undefined : this.resolveId(opts.parent);
    const blockedBy: string[] = [];
    for (const ref of opts.blockedBy ?? []) {
      const id = this.resolveId(ref);
      if (!blockedBy.includes(id)) blockedBy.push(id);
    }
    return this.backend.create({ ...opts, parent, blockedBy });
  }

  loadAll(includeArchived = false): Task[] {
    return this.backend.list(includeArchived);
  }

  /**
   * Load at most `limit` tasks, the most recently created. Used to bound O(N)
   * dedupe scans on mature vaults. Pass `limit = 0` to disable the cap.
   */
  loadRecent(limit: number, includeArchived = false): Task[] {
    const tasks = this.loadAll(includeArchived).sort((a, b) => compareTaskIds(a.id, b.id));
    return limit > 0 ? tasks.slice(-limit) : tasks;
  }

  /** The one task among `tasks` that `identifier` names, or null. */
  private matchIn(identifier: string, tasks: Task[]): Task | null {
    const sorted = [...tasks].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

    const pick = (matches: Task[]): Task | null => {
      if (matches.length === 1) return matches[0];
      if (matches.length === 0) return null;
      const names = matches.map((m) => `${m.slug}.md`);
      throw new Error(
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
      if (!Number.isSafeInteger(numId)) return null;
      // Accept the identifier as typed (e.g. "0001-*") and also zero-padded
      // to padWidth (so "1" finds "0001-*" with padWidth=4).
      const prefixes = [`${identifier}-`, `${String(numId).padStart(this.config.padWidth, "0")}-`];
      return pick(sorted.filter((t) => prefixes.some((p) => t.slug.startsWith(p))));
    }

    // 2. ULID prefix match (case-insensitive). Requires at least 4 characters
    //    of canonical Crockford base32 to avoid trivial collisions.
    if (looksLikeUlidPrefix(identifier)) {
      const upper = identifier.toUpperCase();
      const hit = pick(sorted.filter((t) => t.id.toUpperCase().startsWith(upper)));
      if (hit) return hit;
    }

    // 3. Substring match on the slug (the filename stem).
    const query = identifier.toLowerCase();
    return pick(sorted.filter((t) => t.slug.toLowerCase().includes(query)));
  }

  private archived(): Task[] {
    return this.loadAll(true).filter((t) => this.backend.isArchived(t));
  }

  find(identifier: string): Task {
    const hit = this.matchIn(identifier, this.loadAll());
    if (hit) return hit;
    if (this.matchIn(identifier, this.archived())) {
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
    const hit =
      this.matchIn(identifier, this.loadAll()) ?? this.matchIn(identifier, this.archived());
    if (hit) return hit;
    throw new Error(`No task matching '${identifier}'`);
  }

  /** Canonical id of the task a ref names, in the backlog or the archive. */
  private resolveId(ref: string): string {
    if (!ref.trim()) throw new Error("Pass a task id (e.g. 0042); got an empty one.");
    return this.findIncludingArchive(ref).id;
  }

  /** True if the task is filed in the archive. */
  isArchived(task: Task): boolean {
    return this.backend.isArchived(task);
  }

  /** Closed = status is an archive status (done, wont-do) or the task is archived. */
  isClosed(task: Task): boolean {
    return this.config.archiveStatuses.includes(task.status) || this.backend.isArchived(task);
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
    return this.backend.claim(this.find(identifier).id, who);
  }

  setStatus(identifier: string, newStatus: string): Task {
    return this.update(identifier, { status: newStatus });
  }

  /** Resolve every ref in `fields` to a canonical id, check self-links, then write. */
  update(identifier: string, fields: UpdateFields): Task {
    const task = this.find(identifier);
    const self = taskIdKey(task.id);
    const resolved: UpdateFields = { ...fields };

    if (fields.parent !== undefined) {
      resolved.parent = this.resolveId(fields.parent);
      if (taskIdKey(resolved.parent) === self) {
        throw new Error(`Pass a different --parent; task '${task.id}' cannot be its own parent.`);
      }
    }

    if (fields.addBlockedBy !== undefined) {
      resolved.addBlockedBy = fields.addBlockedBy.map((ref) => {
        const id = this.resolveId(ref);
        if (taskIdKey(id) === self) {
          throw new Error(
            `Pass a different --add-blocked-by; task '${task.id}' cannot block itself.`
          );
        }
        return id;
      });
    }

    if (fields.removeBlockedBy !== undefined) {
      resolved.removeBlockedBy = fields.removeBlockedBy.map((ref) => {
        // Match the stored id first, so an id that names no task can still be removed.
        const id = task.blockedBy.some((b) => taskIdKey(b) === taskIdKey(ref))
          ? ref
          : this.resolveId(ref);
        if (!task.blockedBy.some((b) => taskIdKey(b) === taskIdKey(id))) {
          throw new Error(
            `Check the id with vt show ${task.id}; task '${task.id}' is not blocked by '${ref}'.`
          );
        }
        return id;
      });
    }

    return this.backend.update(task.id, resolved);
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

  /** Open tasks older than `days` with no activity since they were created, oldest first. */
  stale(days = 14): Array<{ task: Task; ageDays: number }> {
    const today = new Date();
    const candidates: Array<{ task: Task; ageDays: number }> = [];
    let earliestDate = "";

    for (const task of this.loadAll().filter((t) => t.status === "open")) {
      if (!task.created || !/^\d{4}-\d{2}-\d{2}/.test(task.created)) continue;
      const created = new Date(task.created);
      const age = Math.floor((today.getTime() - created.getTime()) / (1000 * 60 * 60 * 24));
      if (age < days) continue;
      candidates.push({ task, ageDays: age });
      if (!earliestDate || task.created < earliestDate) {
        earliestDate = task.created;
      }
    }

    // A backend with no activity signal counts every candidate as stale.
    const active =
      candidates.length > 0 && this.backend.activeSlugs
        ? this.backend.activeSlugs(
            earliestDate.slice(0, 10),
            candidates.map((c) => c.task.slug)
          )
        : new Set<string>();
    return candidates.filter((c) => !active.has(c.task.slug)).sort((a, b) => b.ageDays - a.ageDays);
  }

  archiveCompleted(): Task[] {
    const archived: Task[] = [];
    for (const { id, status } of this.loadAll()) {
      if (!this.config.archiveStatuses.includes(status)) continue;
      const task = this.backend.archive(id);
      if (task) archived.push(task);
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

  /** The task as stored, markdown with frontmatter. */
  raw(task: Task): string {
    return this.backend.raw(task);
  }

  /** Relative path from vault root, for display. */
  relativePath(filePath: string): string {
    return relative(this.config.vaultRoot, filePath);
  }
}
