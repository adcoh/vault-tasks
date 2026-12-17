import { readFileSync } from "node:fs";
import type { Config } from "../config.js";
import { sanitizeForDisplay, taskToJson } from "../output.js";
import { toRelPosix } from "../paths.js";
import { TaskStore } from "../store.js";

export function cmdShow(config: Config, args: { identifier: string; json?: boolean }): void {
  const store = new TaskStore(config);
  // Read-only, so an archived task is a valid answer (e.g. a closed blocker).
  const task = store.findIncludingArchive(args.identifier);
  const { children, blockers } = store.links(task);

  if (args.json) {
    const brief = (t: { id: string; title: string; status: string }) => ({
      id: t.id,
      title: t.title,
      status: t.status,
    });
    console.log(
      JSON.stringify(
        {
          ...taskToJson(task, toRelPosix(task.filePath, config.vaultRoot)),
          body: task.body,
          children: children.map((c) => ({ ...brief(c), assignee: c.assignee })),
          blockers: blockers.map(({ id, task: b }) => ({
            ...(b ? brief(b) : { id, title: "", status: "missing" }),
            resolved: b !== null && store.isClosed(b),
          })),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(readFileSync(task.filePath, "utf-8"));
  const line = (id: string, status: string, title: string): string =>
    `  ${sanitizeForDisplay(id)} [${sanitizeForDisplay(status)}] ${sanitizeForDisplay(title)}`;
  if (children.length > 0) {
    console.log("Children:");
    for (const c of children) console.log(line(c.id, c.status, c.title));
  }
  if (blockers.length > 0) {
    console.log("Blocked by:");
    for (const { id, task: b } of blockers) {
      console.log(b ? line(b.id, b.status, b.title) : line(id, "missing", "(names no task)"));
    }
  }
}
