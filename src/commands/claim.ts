import { userInfo } from "node:os";
import type { Config } from "../config.js";
import { sanitizeForDisplay } from "../output.js";
import { TaskStore } from "../store.js";

export function cmdClaim(config: Config, args: { identifier: string; as?: string }): void {
  let name = args.as;
  if (name === undefined) {
    try {
      name = userInfo().username;
    } catch {
      throw new Error("Pass a claimant name with --as <name>; the OS user name is unavailable.");
    }
  }
  const store = new TaskStore(config);
  const before = store.find(args.identifier);
  const task = store.claim(args.identifier, name);
  const who = sanitizeForDisplay(task.assignee);
  const file = `${sanitizeForDisplay(task.slug)}.md`;
  if (before.assignee === task.assignee) {
    console.log(`${file}: already claimed by ${who}`);
  } else {
    console.log(
      `${file}: claimed by ${who} (${sanitizeForDisplay(before.status)} → ${task.status})`
    );
  }
}
