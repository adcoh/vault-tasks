import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Shared by the tests that need a real `vt serve` process.

// import.meta.dirname needs Node 20.11; the URL form works on every Node 20.
export const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
export const TOKEN = "test-token-0123456789abcdef";

/** Start `vt serve` on a free port in `dir`; resolves with its url once it listens. */
export function startServer(
  dir: string,
  env: Record<string, string> = {}
): Promise<{ proc: ChildProcess; url: string }> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, [CLI, "serve", "--port", "0"], {
      cwd: dir,
      env: { ...process.env, VT_SERVER_TOKEN: TOKEN, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    proc.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
      const m = out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) done({ proc, url: m[1] });
    });
    proc.stderr?.on("data", (d: Buffer) => {
      err += d.toString();
    });
    proc.on("exit", (code) => fail(new Error(`vt serve exited ${code}: ${err}`)));
  });
}

// Echoes `<method> <x-test header> <body>` with status 201; /slow never answers.
const ECHO = `
  const http = require("node:http");
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/slow") return;
      res.writeHead(201, { "content-type": "text/plain" });
      res.end(req.method + " " + req.headers["x-test"] + " " + body);
    });
  });
  s.listen(0, "127.0.0.1", () => console.log(s.address().port));
`;

/**
 * Start the echo server in a child process: a test blocked inside syncFetch
 * can't run an in-process server.
 */
export function startEchoServer(): Promise<{ proc: ChildProcess; base: string }> {
  const proc = spawn(process.execPath, ["-e", ECHO], { stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((done) => {
    proc.stdout?.once("data", (d: Buffer) =>
      done({ proc, base: `http://127.0.0.1:${d.toString().trim()}` })
    );
  });
}
