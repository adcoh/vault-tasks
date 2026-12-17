import type { Config } from "../config.js";
import { formatTaskTable, sortByPriority, taskToJson } from "../output.js";
import { toRelPosix } from "../paths.js";
import { TaskStore } from "../store.js";

export function cmdList(
  config: Config,
  args: {
    status?: string;
    priority?: string;
    tag?: string;
    all?: boolean;
    parent?: string;
    frontier?: string;
    json?: boolean;
  }
): void {
  if (args.parent !== undefined && args.frontier !== undefined) {
    console.error("Error: pass either --parent or --frontier, not both.");
    process.exitCode = 1;
    return;
  }
  const store = new TaskStore(config);
  // When filtering by status, include archive (done tasks may be there)
  const includeArchived = args.all || !!args.status;
  let tasks =
    args.frontier !== undefined
      ? store.frontier(args.frontier)
      : args.parent !== undefined
        ? store.children(args.parent)
        : store.loadAll(includeArchived);

  if (args.status) {
    tasks = tasks.filter((t) => t.status === args.status);
  } else if (!args.all) {
    // --parent reads the archive too; drop archived children unless --all/--status.
    tasks = tasks.filter(
      (t) => (t.status === "open" || t.status === "in-progress") && !store.isClosed(t)
    );
  }

  if (args.priority) {
    tasks = tasks.filter((t) => t.priority === args.priority);
  }

  if (args.tag) {
    tasks = tasks.filter((t) => t.tags.includes(args.tag!));
  }

  // Children and the frontier keep creation order (a map's steps); the rest sorts by priority.
  if (args.parent === undefined && args.frontier === undefined) tasks = sortByPriority(tasks);

  if (args.json) {
    console.log(
      JSON.stringify(
        tasks.map((t) => taskToJson(t, toRelPosix(t.filePath, config.vaultRoot))),
        null,
        2
      )
    );
  } else {
    console.log(formatTaskTable(tasks));
  }
}
