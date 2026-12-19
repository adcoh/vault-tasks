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
