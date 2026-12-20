import { type MessagePort, workerData } from "node:worker_threads";

// The async half of sync-fetch.ts: runs each request, posts the reply, then
// wakes the main thread, which is blocked in Atomics.wait on `flag`.
const { flag, port } = workerData as { flag: Int32Array; port: MessagePort };

port.on("message", async (req: { url: string; init: RequestInit; timeoutMs: number }) => {
  let reply: { status: number; body: string } | { error: string };
  try {
    const res = await fetch(req.url, { ...req.init, signal: AbortSignal.timeout(req.timeoutMs) });
    reply = { status: res.status, body: await res.text() };
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    reply = { error: `${(err as Error).message}${code ? ` (${code})` : ""}` };
  }
  port.postMessage(reply);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
