import type { AppServerResponse } from "@legioncode/app-server/protocol";
import { runDiagnostic } from "@legioncode/sdk";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, rename } from "node:fs/promises";
import { join } from "node:path";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const recent = new Map<string, number>();
let writing = Promise.resolve();
let pending = 0;
let warned = false;

function warn() {
  if (!warned) console.warn("Development run diagnostics unavailable or incomplete");
  warned = true;
}

// Write inside the active private account directory. Never follow a log symlink,
// append to another user's file, or let a slow disk block IPC responses.
async function append(directory: string, lines: string) {
  if (await realpath(directory) !== directory) throw new Error("Invalid diagnostics directory");
  const path = join(directory, "runs.jsonl");
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags, 0o600);
  let rotate = false;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || (process.getuid &&
        (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) throw new Error();
    await file.writeFile(lines);
    rotate = info.size + Buffer.byteLength(lines) >= 2 * 1024 * 1024;
  } finally {
    await file.close();
  }
  if (rotate) await rename(path, path + ".1");
}

/** Only validated App Server responses enter this boundary. The raw response
 * is never passed to the write queue, including for transport failures. */
export function recordRunDiagnostics(directory: string | undefined, target: "local" | "cloud", response?: AppServerResponse) {
  if (DESKTOP_HOSTED_TARGET.target !== "development" || !directory) return;
  try {
    const observed = new Date().toISOString();
    const rows: string[] = [];
    const record = (row: object) => rows.push(JSON.stringify({ observed, target, ...row }));
    const turnKey = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 16);
    if (!response) record({ type: "transport_failed" });
    else if (!response.ok) {
      record({ type: "request_failed", method: response.method, code: response.error.code,
        status: response.error.statusCode, retryable: response.error.retryable });
    } else if (response.method === "turn/lifecycleEvents") {
      for (const event of response.result.events) {
        const turn = turnKey(event.turnId);
        const key = target + turn;
        if (event.sequence <= (recent.get(key) ?? 0)) continue;
        recent.set(key, event.sequence);
        if (recent.size > 256) recent.delete(recent.keys().next().value!);
        const row = runDiagnostic(event);
        if (row) record({ turn, ...row });
      }
      const recovery = response.result.recovery;
      if (recovery) record({ turn: turnKey(recovery.turnId), type: "recovery_required", code: recovery.reason });
    }
    if (!rows.length) return;
    if (pending >= 64) return warn();
    const lines = rows.join("\n") + "\n";
    pending++;
    writing = writing.then(() => append(directory, lines)).catch(warn).finally(() => { pending--; });
  } catch {
    warn();
  }
}
