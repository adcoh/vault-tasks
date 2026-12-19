import type { UpdateFields } from "./store.js";
import type { CreateTaskOpts, Task } from "./task.js";

/**
 * Where tasks live: the seam a task tracker plugs into. `TaskStore` resolves
 * user refs (`42`, a ULID prefix, a slug fragment) to canonical ids and runs
 * every query (find, children, frontier, search, tags) over `list`; a backend
 * only stores tasks and makes each write atomic.
 *
 * Shipped: `FileTaskBackend` (markdown files, file-backend.ts) and
 * `HttpTaskBackend` (a `vt serve` server, http-backend.ts). An issue tracker
 * implements the same seven methods.
 */
export interface TaskBackend {
  /** Every task, in any order; archived ones too when `includeArchived`. */
  list(includeArchived: boolean): Task[];
  /** True if the task is filed away in the archive (closed for good). */
  isArchived(task: Task): boolean;
  /** The task as markdown with frontmatter, for `vt show`. */
  raw(task: Task): string;
  /** Create a task and assign its id. `parent`/`blockedBy` are canonical ids. */
  create(opts: CreateTaskOpts): Task;
  /**
   * Apply `fields` to task `id` atomically and return the result. Ids in
   * `fields` are canonical. Rejects a status or priority the backend doesn't know.
   */
  update(id: string, fields: UpdateFields): Task;
  /**
   * Atomically set `assignee` and status `in-progress`. A no-op if `name`
   * already holds it; refuses if someone else does, or the task is closed.
   */
  claim(id: string, name: string): Task;
  /** Archive task `id` if its status is still an archive status; null if it was reopened. */
  archive(id: string): Task | null;
  /** Optional: which of `slugs` saw activity since `since` (YYYY-MM-DD), for `vt stale`. */
  activeSlugs?(since: string, slugs: string[]): Set<string>;
}
