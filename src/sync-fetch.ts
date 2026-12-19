import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";

/**
 * Blocking `fetch` for the synchronous TaskStore API: a worker thread does the
 * request while this thread waits on a shared flag. Stdlib only.
 */
let bridge: { worker: Worker; port: MessagePort; flag: Int32Array } | null = null;

export function syncFetch(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs = 30_000
): { status: number; body: string } {
  if (!bridge) {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(new URL("./sync-fetch-worker.js", import.meta.url), {
      workerData: { flag, port: port2 },
      transferList: [port2],
    });
    // Neither may keep the CLI alive once main() returns.
    worker.unref();
    // A worker that fails to start shows up as the timeout below; don't let it also crash.
    worker.on("error", () => {
      bridge = null;
    });
    port1.unref();
    bridge = { worker, port: port1, flag };
  }
  const { port, flag } = bridge;
  Atomics.store(flag, 0, 0);
  port.postMessage({ url, init, timeoutMs });
  // Extra margin for worker start-up on the first call.
  const waited = Atomics.wait(flag, 0, 0, timeoutMs + 5_000);
  const reply = receiveMessageOnPort(port)?.message as
    | { status: number; body: string }
    | { error: string }
    | undefined;
  if (waited === "timed-out" || reply === undefined) {
    // A late reply would be read as the answer to the next request: drop the worker.
    void bridge.worker.terminate();
    bridge = null;
    throw new Error(`Check the server is up; no reply from ${url} within ${timeoutMs} ms.`);
  }
  if ("error" in reply) {
    throw new Error(`Check [backend] url and that vt serve is running; ${url}: ${reply.error}`);
  }
  return reply;
}
