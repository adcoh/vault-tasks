import type { Config } from "../config.js";
import { TaskStore } from "../store.js";
import { splitIds } from "./new.js";

export function cmdEdit(
  config: Config,
  args: {
    identifier: string;
    status?: string;
    priority?: string;
    tags?: string;
    parent?: string;
    addBlockedBy?: string;
    removeBlockedBy?: string;
  }
): void {
  const store = new TaskStore(config);
  const tags = args.tags ? args.tags.split(",").map((t) => t.trim()) : undefined;
  const task = store.update(args.identifier, {
    status: args.status,
    priority: args.priority,
    tags,
    parent: args.parent,
    addBlockedBy: splitIds(args.addBlockedBy),
    removeBlockedBy: splitIds(args.removeBlockedBy),
  });
  console.log(`Updated: ${task.slug}.md`);
}
