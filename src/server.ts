import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Config } from "./config.js";
import { FileTaskBackend, gitLogArgs, slugsIn } from "./file-backend.js";
import type { WireTask } from "./http-backend.js";
import { toRelPosix } from "./paths.js";
import { TaskStore } from "./store.js";
import type { Task } from "./task.js";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** A client mistake: answered 400 with its message. Anything else is a 500. */
class BadRequest extends Error {}

/** `fields` must be an object holding only `allowed` keys, each a string or a string list as listed. */
function checkShape(
  raw: unknown,
  what: string,
  allowed: Record<string, "string" | "list">
): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new BadRequest(`Send ${what} as a JSON object.`);
  }
  const o = raw as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) {
    const kind = Object.hasOwn(allowed, k) ? allowed[k] : undefined;
    if (kind === undefined) throw new BadRequest(`Drop ${what}.${k}; vt serve doesn't know it.`);
    const ok =
      kind === "string"
        ? typeof v === "string"
        : Array.isArray(v) && v.every((x) => typeof x === "string");
    if (!ok)
      throw new BadRequest(
        `Send ${what}.${k} as a ${kind === "string" ? "string" : "list of strings"}.`
      );
  }
  return o;
}

/** Absent is false; anything but a JSON boolean is refused, not guessed at. */
const boolArg = (o: Record<string, unknown>, k: string): boolean => {
  const v = Object.hasOwn(o, k) ? o[k] : false; // null is refused, not read as false
  if (typeof v !== "boolean") throw new BadRequest(`Send ${k} as true or false.`);
  return v;
};

const stringArg = (o: Record<string, unknown>, k: string): string => {
  const v = o[k];
  if (typeof v !== "string") throw new BadRequest(`Send ${k} as a string.`);
  return v;
};

/**
 * `vt serve`: this vault's tasks over HTTP, for `[backend] type = "http"`
 * clients. One endpoint, `POST /v1/rpc`, takes `{op, ...}` with a bearer token
 * and answers `{result}` or `{code, message}`. Each op runs through a
 * `TaskStore` on the markdown files, so the server re-resolves and re-validates
 * every ref with its own config, and the file locks make each write atomic.
 */
export function createVtServer(config: Config, token: string): Server {
  const files = new FileTaskBackend(config);
  const store = new TaskStore(config, files);
  const want = createHash("sha256").update(token).digest();

  const wire = (t: Task): WireTask => {
    const { filePath, ...rest } = t;
    return { ...rest, path: toRelPosix(filePath, config.vaultRoot), archived: files.isArchived(t) };
  };

  const run = (req: Record<string, unknown>): unknown => {
    switch (req["op"]) {
      case "list":
        return store.loadAll(boolArg(req, "includeArchived")).map(wire);
      case "raw": {
        // By exact id, parsing one file: vt export calls this once per task.
        const task = files.findById(stringArg(req, "id"));
        if (!task) throw new BadRequest(`No task with id '${stringArg(req, "id")}'.`);
        return files.raw(task);
      }
      case "create": {
        const opts = checkShape(req["opts"], "opts", {
          title: "string",
          priority: "string",
          tags: "list",
          source: "string",
          body: "string",
          parent: "string",
          blockedBy: "list",
        });
        if (typeof opts["title"] !== "string" || !opts["title"].trim()) {
          throw new BadRequest("Send opts.title as a non-empty string.");
        }
        return wire(store.create(opts as { title: string }));
      }
      case "update": {
        const fields = checkShape(req["fields"], "fields", {
          status: "string",
          priority: "string",
          tags: "list",
          parent: "string",
          addBlockedBy: "list",
          removeBlockedBy: "list",
          assignee: "string",
        });
        return wire(store.update(stringArg(req, "id"), fields));
      }
      case "claim":
        return wire(store.claim(stringArg(req, "id"), stringArg(req, "name")));
      case "archive": {
        const task = files.archive(store.find(stringArg(req, "id")).id);
        return task && wire(task);
      }
      case "activeSlugs": {
        const slugs = req["slugs"];
        if (!Array.isArray(slugs) || !slugs.every((s) => typeof s === "string")) {
          throw new BadRequest("Send slugs as a list of strings.");
        }
        const since = stringArg(req, "since");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new BadRequest("Send since as YYYY-MM-DD.");
        // Async: a long git log must not stall every other client.
        return new Promise<string[]>((done) => {
          execFile(
            "git",
            gitLogArgs(since),
            { cwd: config.vaultRoot, timeout: 15000, maxBuffer: 256 * 1024 * 1024 },
            (err, stdout) => done(err ? [] : [...slugsIn(stdout.toLowerCase(), slugs)])
          );
        });
      }
      case "import":
        files.importFile(stringArg(req, "name"), stringArg(req, "text"), boolArg(req, "archived"));
        return null;
      default:
        throw new BadRequest(`Unknown op ${JSON.stringify(req["op"])}.`);
    }
  };

  const send = (res: ServerResponse, status: number, payload: unknown): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };

  /** 400 for a refused request (bad input, invalid status, already claimed); 500 for an fault. */
  const fail = (res: ServerResponse, err: unknown): void => {
    const code = (err as { code?: unknown }).code;
    // A raw fs error names a path on the server's disk; never hand one out.
    const fromFs = typeof (err as { syscall?: unknown }).syscall === "string";
    // Store refusals are plain Errors; a TypeError and the like is a bug, so a 500.
    const refusal =
      err instanceof BadRequest || (err instanceof Error && err.constructor === Error && !fromFs);
    if (code === "EEXIST" && !fromFs) {
      send(res, 409, { code, message: "A task file with this name already exists on the server." });
    } else if (code === "EIDTAKEN" && err instanceof Error) {
      send(res, 409, { code, message: err.message });
    } else if (refusal) {
      send(res, 400, { code: "EREFUSED", message: err.message });
    } else {
      console.error(err);
      send(res, 500, {
        code: "EINTERNAL",
        message: "Check the vt serve log; the server hit an internal error.",
      });
    }
  };

  const authorized = (req: IncomingMessage): boolean => {
    const header = req.headers.authorization ?? "";
    if (!header.startsWith("Bearer ")) return false;
    const got = createHash("sha256").update(header.slice(7)).digest();
    return timingSafeEqual(got, want);
  };

  return createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/rpc") {
      send(res, 404, { code: "ENOTFOUND", message: "POST /v1/rpc is the only endpoint." });
      return;
    }
    if (!authorized(req)) {
      send(res, 401, {
        code: "EAUTH",
        message: "Set VT_SERVER_TOKEN on the client to the server's token.",
      });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        send(res, 413, { code: "ETOOBIG", message: "Send at most 4 MiB per request." });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.headersSent) return;
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
      } catch {
        send(res, 400, { code: "EREFUSED", message: "Send the request body as JSON." });
        return;
      }
      // Every op but activeSlugs is synchronous, so Node runs it to completion
      // before the next request: that is what makes each write atomic.
      Promise.resolve()
        .then(() => {
          if (typeof body !== "object" || body === null || Array.isArray(body)) {
            throw new BadRequest("Send a JSON object.");
          }
          return run(body as Record<string, unknown>);
        })
        .then(
          (result) => send(res, 200, { result }),
          (err: unknown) => fail(res, err)
        );
    });
  });
}
