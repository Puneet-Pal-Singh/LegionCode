import { Transform, type Readable, type Writable } from "node:stream";
import { z } from "zod";

const status = z.object({
  threadId: z.string(),
  status: z.object({ type: z.string() }),
});
const item = z.object({
  threadId: z.string(),
  turnId: z.string(),
  item: z.object({ id: z.string().min(1) }),
});
const envelope = z.object({
  method: z.string().optional(),
  params: z.unknown(),
});
const turn = z.object({
  threadId: z.string(),
  turn: z.object({ id: z.string(), status: z.string() }),
});

// Observe the same bounded native stream as CodexStdioTransport, preserving
// every byte and its backpressure. The driver still owns framing and commit ACKs.
export function observeCodex(process: { stdin: Writable; stdout: Readable }) {
  const openItems = new Set<string>();
  let pending = Buffer.alloc(0);
  let thread: string | undefined;
  let started: string | undefined;
  let terminal: string | undefined;
  let active = false;
  let idle = false;
  let invalid = false;
  let sealed = false;
  let wake: (() => void) | undefined;
  function observe(line: Buffer) {
    const frame = envelope.parse(JSON.parse(line.toString("utf8")));
    if (frame.method === "thread/status/changed") {
      const { threadId, status: current } = status.parse(frame.params);
      thread ??= threadId;
      if (thread !== threadId) invalid = true;
      if (current.type === "active") active = true;
      idle = active && current.type === "idle";
      if (sealed && !idle) invalid = true;
    } else if (
      frame.method === "turn/started" ||
      frame.method === "turn/completed"
    ) {
      const { threadId, turn: native } = turn.parse(frame.params);
      thread ??= threadId;
      if (thread !== threadId || terminal) invalid = true;
      if (frame.method === "turn/started") {
        if (started) invalid = true;
        started = native.id;
        idle = false;
      } else {
        if (
          started !== native.id ||
          !["completed", "failed", "interrupted"].includes(native.status)
        )
          invalid = true;
        terminal = native.status;
      }
    } else if (
      frame.method === "item/started" ||
      frame.method === "item/completed"
    ) {
      const native = item.parse(frame.params);
      if (sealed || native.threadId !== thread || native.turnId !== started)
        invalid = true;
      if (frame.method === "item/started") {
        if (openItems.size >= 1024 || openItems.has(native.item.id))
          invalid = true;
        else openItems.add(native.item.id);
      } else openItems.delete(native.item.id);
    } else if (sealed && frame.method?.startsWith("item/")) invalid = true;
  }
  const stdout = new Transform({
    transform(chunk: Buffer, _, done) {
      if (!invalid) {
        try {
          pending = Buffer.concat([pending, chunk]);
          let end: number;
          while ((end = pending.indexOf(10)) >= 0) {
            if (end > 4194304) throw new RangeError();
            observe(pending.subarray(0, end));
            pending = pending.subarray(end + 1);
          }
          if (pending.length > 4194304) invalid = true;
          if (!pending.length || invalid) pending = Buffer.alloc(0);
        } catch {
          invalid = true;
        }
        wake?.();
      }
      done(null, chunk);
    },
  });
  process.stdout.once("error", () =>
    stdout.destroy(new Error("Codex output failed")),
  );
  process.stdout.once("close", () => {
    if (!process.stdout.readableEnded) stdout.destroy();
  });
  stdout.on("error", () => {
    invalid = true;
    wake?.();
  });
  process.stdout.pipe(stdout);
  return {
    stdout,
    async seal(
      threadId: string,
      turnId: string,
      interrupted: boolean,
      signal: AbortSignal,
      stopSignal: AbortSignal,
    ) {
      const matches = () =>
        !invalid &&
        !signal.aborted &&
        thread === threadId &&
        started === turnId &&
        !!terminal &&
        (terminal === "interrupted") === interrupted &&
        openItems.size === 0 &&
        idle &&
        !pending.length;
      // The interrupt request already latched Stop. Its terminal and idle
      // notifications may arrive in different stdout reads. Drain both before
      // closing stdin, while still honoring cancellation of the process owner.
      if (
        !matches() &&
        !invalid &&
        !signal.aborted &&
        (interrupted || !stopSignal.aborted) &&
        !stdout.destroyed
      ) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            stopSignal.removeEventListener("abort", finish);
            stdout.off("end", finish);
            wake = undefined;
            resolve();
          };
          const timer = setTimeout(finish, 30000);
          signal.addEventListener("abort", finish, { once: true });
          if (!interrupted) stopSignal.addEventListener("abort", finish, { once: true });
          stdout.once("end", finish);
          wake = () => {
            if (matches() || invalid) finish();
          };
        });
      }
      if (
        !matches() ||
        sealed ||
        !process.stdin.writable ||
        stdout.readableEnded
      )
        return false;
      sealed = true;
      process.stdin.end();
      return true;
    },
    complete: () =>
      sealed && !invalid && !pending.length && stdout.readableEnded,
  };
}
