/**
 * Task-link checks over `parent` / `blocked_by`:
 * - an id that names no task (backlog or archive),
 * - a blocking cycle (reported once, rotated to start at its lowest id),
 * - an open child of a closed parent.
 */

import { sanitizeForDisplay } from "../../output.js";
import { compareTaskIds, taskIdKey } from "../../store.js";
import type { Task } from "../../task.js";
import type { TaskLinkIssue } from "../types.js";

export function findTaskLinkIssues(
  tasks: Task[],
  archiveStatuses: string[],
  isArchived: (t: Task) => boolean,
  relPath: (t: Task) => string
): TaskLinkIssue[] {
  const isClosed = (t: Task): boolean => archiveStatuses.includes(t.status) || isArchived(t);
  const sorted = [...tasks].sort((a, b) => compareTaskIds(a.id, b.id));
  const byKey = new Map<string, Task>();
  for (const t of sorted) if (!byKey.has(taskIdKey(t.id))) byKey.set(taskIdKey(t.id), t);
  const show = sanitizeForDisplay;
  const out: TaskLinkIssue[] = [];

  for (const t of sorted) {
    const at = (issue: string): void => {
      out.push({ filePath: relPath(t), issue });
    };
    if (t.parent !== "") {
      const parent = byKey.get(taskIdKey(t.parent));
      if (!parent) {
        at(`parent '${show(t.parent)}' names no task`);
      } else if (!isClosed(t) && isClosed(parent)) {
        const why = archiveStatuses.includes(parent.status) ? parent.status : "archived";
        at(`open child of closed parent ${show(parent.id)} (${show(why)})`);
      }
    }
    for (const ref of t.blockedBy) {
      if (!byKey.has(taskIdKey(ref))) at(`blocked_by '${show(ref)}' names no task`);
    }
  }

  // Blocking cycles: DFS over resolved blocked_by edges.
  const state = new Map<Task, 1 | 2>(); // 1 = on stack, 2 = done
  const stack: Task[] = [];
  const seen = new Set<string>();
  const visit = (t: Task): void => {
    state.set(t, 1);
    stack.push(t);
    for (const ref of t.blockedBy) {
      const next = byKey.get(taskIdKey(ref));
      if (!next) continue;
      if (state.get(next) === 1) {
        const cycle = stack.slice(stack.indexOf(next));
        let start = 0;
        for (let i = 1; i < cycle.length; i++) {
          if (compareTaskIds(cycle[i].id, cycle[start].id) < 0) start = i;
        }
        const ordered = [...cycle.slice(start), ...cycle.slice(0, start)];
        const ids = ordered.map((c) => show(c.id));
        const key = ids.join(" ");
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            filePath: relPath(ordered[0]),
            issue: `blocking cycle: ${[...ids, ids[0]].join(" → ")}`,
          });
        }
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(t, 2);
  };
  for (const t of sorted) if (!state.has(t)) visit(t);

  return out;
}
