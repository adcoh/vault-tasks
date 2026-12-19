import type { AddressInfo } from "node:net";
import type { Config } from "../config.js";
import { createVtServer } from "../server.js";

const MIN_TOKEN_LENGTH = 16;

/** Serve this vault's backlog to `[backend] type = "http"` clients until killed. */
export async function cmdServe(
  config: Config,
  args: { port?: string; host?: string }
): Promise<void> {
  if (config.backend?.type === "http") {
    throw new Error(
      'Run vt serve in a vault whose [backend] type is "fs"; this one points at another server.'
    );
  }
  const token = process.env["VT_SERVER_TOKEN"] ?? "";
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `Set VT_SERVER_TOKEN to a random secret of at least ${MIN_TOKEN_LENGTH} characters (e.g. openssl rand -hex 32).`
    );
  }
  const rawPort = args.port ?? "8787";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) {
    throw new Error(`Pass --port as a number from 0 to 65535; got '${rawPort}'.`);
  }
  const host = args.host ?? "127.0.0.1";

  const server = createVtServer(config, token);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, done);
  });
  const { port: bound } = server.address() as AddressInfo;
  console.log(`vt serve: listening on http://${host}:${bound}`);
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    console.error(
      "Warning: vt serve speaks plain HTTP. Put TLS in front (a tunnel or reverse proxy) before " +
        "clients connect from other machines; they accept only https:// urls off localhost."
    );
  }
}
