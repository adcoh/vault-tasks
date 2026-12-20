import { basename, join } from "node:path";
import type { TaskBackend } from "./backend.js";
import type { Config, HttpBackendConfig } from "./config.js";
import type { UpdateFields } from "./store.js";
import { syncFetch } from "./sync-fetch.js";
import type { CreateTaskOpts, Task } from "./task.js";

/** A task as it crosses the wire: `path` is relative to the server's vault root. */
export interface WireTask extends Omit<Task, "filePath"> {
  path: string;
  archived: boolean;
}

const isLoopback = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
};

/**
 * Parse a vt serve url: https, or plain http to loopback only, since the bearer
 * token rides every request. Throws an actionable error otherwise.
 */
export function parseServerUrl(raw: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    throw new Error(
      `Set [backend] url to the vt serve address (https://host:port); got ${JSON.stringify(raw)}.`
    );
  }
  if (url.search || url.hash || url.username || url.password) {
    throw new Error(
      `Drop the query, fragment and credentials from [backend] url; got ${url.origin}${url.pathname}.`
    );
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error(
      `Use an https:// [backend] url (plain http is allowed only for localhost); got ${url.origin}.`
    );
  }
  return url;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/**
 * A `vt serve` server as the backend (protocol in server.ts). The server runs
 * every write under its own lock, so a claim is atomic across all its clients.
 */
export class HttpTaskBackend implements TaskBackend {
  private readonly endpoint: string;
  private readonly token: string;
  private readonly archivedTasks = new WeakSet<Task>();

  constructor(
    private readonly config: Config,
    backend: HttpBackendConfig
  ) {
    // Checked here too, not only in loadConfig: library callers build this directly.
    const url = parseServerUrl(backend.url);
    // .vault-tasks.toml is usually committed, so a cloned repo picks the url:
    // the token goes only to loopback or a host the user's own env trusts.
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const trusted = (process.env["VT_SERVER_TRUSTED_HOSTS"] ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    if (!isLoopback(host) && !trusted.includes(host)) {
      throw new Error(
        `Export VT_SERVER_TRUSTED_HOSTS=${host} to allow it; vt won't send $VT_SERVER_TOKEN to ` +
          `${host}, a host set by .vault-tasks.toml.`
      );
    }
    const token = process.env["VT_SERVER_TOKEN"] ?? "";
    if (!token) {
      throw new Error(
        'Set VT_SERVER_TOKEN to the vt serve token; [backend] type = "http" needs it.'
      );
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/rpc`; // keeps a reverse-proxy prefix
    this.endpoint = url.href;
    this.token = token;
  }

  /** One rpc; throws the server's message (with its `code`) on any non-200. */
  call(op: string, args: Record<string, unknown> = {}): unknown {
    const res = syncFetch(this.endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify({ op, ...args }),
    });
    let parsed: { result?: unknown; code?: unknown; message?: unknown };
    try {
      parsed = JSON.parse(res.body);
    } catch {
      throw new Error(
        `Check [backend] url points at vt serve; ${this.endpoint} answered HTTP ${res.status} with a non-JSON body.`
      );
    }
    if (res.status !== 200) {
      throw Object.assign(
        new Error(str(parsed.message) || `vt serve answered HTTP ${res.status}.`),
        {
          code: str(parsed.code) || "EREMOTE",
        }
      );
    }
    return parsed.result;
  }

  /** Rebuild a Task from the server's JSON; the server is trusted for shape, not for types. */
  private toTask(raw: unknown): Task {
    const w = (raw ?? {}) as Record<string, unknown>;
    const extra = w["extraMeta"];
    const task: Task = {
      id: str(w["id"]),
      title: str(w["title"]),
      status: str(w["status"]),
      priority: str(w["priority"]),
      tags: strList(w["tags"]),
      created: str(w["created"]),
      source: str(w["source"]),
      parent: str(w["parent"]),
      blockedBy: strList(w["blockedBy"]),
      assignee: str(w["assignee"]),
      body: str(w["body"]),
      // Where vt export puts it: this vault's own dirs, whatever the server's are.
      filePath: join(
        w["archived"] === true ? this.config.archiveDir : this.config.backlogDir,
        basename(str(w["path"]))
      ),
      slug: str(w["slug"]),
      extraMeta: extra && typeof extra === "object" && !Array.isArray(extra) ? { ...extra } : {},
    };
    if (!task.id) throw new Error("Upgrade vt serve to match this vt; it sent a task with no id.");
    if (w["archived"] === true) this.archivedTasks.add(task);
    return task;
  }

  list(includeArchived: boolean): Task[] {
    const tasks = this.call("list", { includeArchived });
    if (!Array.isArray(tasks)) {
      throw new Error("Upgrade vt serve to match this vt; its list reply is not a list.");
    }
    return tasks.map((t) => this.toTask(t));
  }

  isArchived(task: Task): boolean {
    return this.archivedTasks.has(task);
  }

  raw(task: Task): string {
    return str(this.call("raw", { id: task.id }));
  }

  create(opts: CreateTaskOpts): Task {
    return this.toTask(this.call("create", { opts }));
  }

  update(id: string, fields: UpdateFields): Task {
    return this.toTask(this.call("update", { id, fields }));
  }

  claim(id: string, name: string): Task {
    return this.toTask(this.call("claim", { id, name }));
  }

  archive(id: string): Task | null {
    const task = this.call("archive", { id });
    return task === null ? null : this.toTask(task);
  }

  activeSlugs(since: string, slugs: string[]): Set<string> {
    return new Set(strList(this.call("activeSlugs", { since, slugs })));
  }

  /** Send a task file as-is (`vt import`); throws with code `EEXIST` if the server has it. */
  importFile(name: string, text: string, archived: boolean): void {
    this.call("import", { name, text, archived });
  }
}
