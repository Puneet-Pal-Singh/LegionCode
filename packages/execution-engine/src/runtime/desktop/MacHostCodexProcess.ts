import { constants } from "node:os";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { MacHostBrokerError, macHostNumber, macHostText } from "./MacHostBrokerProtocol.js";

export const protectedCodexPath = "/Library/Application Support/LegionCode/NativeExecution/toolchain/codex";
export type CodexWorkspaceAccess = "read-only" | "workspace-write";

// Structural host port. Neither argv nor environment values cross the broker wire.
export interface MacCodexLaunch {
  readonly processGeneration: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly uid?: number;
  readonly gid?: number;
}

export function codexRecipe(request: MacCodexLaunch, root: string, home: string, access: CodexWorkspaceAccess): string {
  const account = ["app-server", "-c", 'model_provider="openai"', "-c", 'openai_base_url=""'];
  const api = ["app-server", "-c", 'model_provider="openai"', "-c", 'openai_base_url="https://api.openai.com/v1"',
    "-c", 'cli_auth_credentials_store="ephemeral"', "-c", 'forced_login_method="api"'];
  const matches = (args: string[]) => Array.isArray(request.args) && args.length === request.args.length &&
    args.every((value, index) => request.args[index] === value);
  const billing = matches(api) ? "Api" : matches(account) ? "Account" : null;
  if (!billing || (access !== "read-only" && access !== "workspace-write") ||
      request.executable !== protectedCodexPath || request.cwd !== root || request.uid !== undefined || request.gid !== undefined ||
      typeof request.processGeneration !== "string" || !/^[A-Za-z0-9._:-]{1,256}$/u.test(request.processGeneration) ||
      request.env.CODEX_HOME !== home || Object.keys(request.env).some(key =>
        !["HOME", "CODEX_HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP", "TZ"].includes(key)))
    throw new MacHostBrokerError("invalid_codex_launch", false);
  return "Codex" + billing + (access === "workspace-write" ? "Write" : "Read");
}

type Reply = ReadonlyMap<string, Buffer>;
type Exchange = (operation: "readCodex" | "writeCodex" | "endCodex", input?: Buffer) => Promise<Reply>;
type Exit = { kind: "exited"; code: number | null; signal: NodeJS.Signals | null };

function exitStatus(reply: Reply): Exit {
  const code = Number(macHostNumber(reply, "exitCode")), signal = Number(macHostNumber(reply, "signal"));
  if (!signal && code <= 255) return { kind: "exited", code, signal: null };
  const name = Object.entries(constants.signals).find(([, value]) => value === signal)?.[0];
  if (code !== 256 || !name) throw new MacHostBrokerError("invalid_codex_exit", true);
  return { kind: "exited", code: null, signal: name as NodeJS.Signals };
}

async function within<T>(operation: Promise<T>, milliseconds: number): Promise<T | undefined> {
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 2147483647)
    throw new RangeError("Invalid broker wait");
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([operation, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

/** Construct only after native image attestation. The original scope owns termination,
 * including descendants which left the initial process group. */
export function superviseCodex(processGeneration: string, nativePid: number, exchange: Exchange,
  seal: () => Promise<void>, stopping: () => boolean, markUnknown: () => void) {
  let stderr = Buffer.alloc(0);
  let finished = false, groupAbsent = false;
  const stdout = new Readable({ read() {} });
  const write = async (bytes: Buffer) => {
    for (let at = 0; at < bytes.length;) {
      const chunk = bytes.subarray(at, at + 32768);
      const accepted = Number(macHostNumber(await exchange("writeCodex", chunk), "accepted"));
      if (accepted > chunk.length) throw new MacHostBrokerError("invalid_codex_write", true);
      if (!accepted) await delay(10);
      at += accepted;
    }
  };
  const stdin = new Writable({
    write(bytes: Buffer, _encoding, callback) { void write(bytes).then(() => callback(), callback); },
    final(callback) {
      if (finished || stopping()) return callback();
      void exchange("endCodex").then(() => callback(), callback);
    },
  });
  const stop = () => { void seal().catch(markUnknown); };
  stdin.on("error", stop);
  const output = new Promise<boolean>(resolve => {
    stdout.once("end", () => resolve(true));
    stdout.once("error", () => resolve(false));
    stdout.once("close", () => {
      if (!stdout.readableEnded) { resolve(false); stop(); }
    });
  });
  let resolveExit!: (exit: Exit) => void;
  const exited = new Promise<Exit>(resolve => { resolveExit = resolve; });
  const confirmExit = (reply: Reply) => {
    const exit = exitStatus(reply);
    finished = true;
    resolveExit(exit);
  };
  const confirmClosure = (reply: Reply) => {
    confirmExit(reply);
    groupAbsent = reply.get("groupAbsent")?.equals(Buffer.from("true")) === true;
  };
  const drain = (async () => {
    for (;;) {
      const reply = await exchange("readCodex");
      const out = reply.get("stdout"), err = reply.get("stderr");
      if (!out || !err || out.length > 32768 || err.length > 32768 || macHostText(reply, "truncated") !== "false")
        throw new MacHostBrokerError("invalid_codex_output", true);
      if (err.length) stderr = Buffer.concat([stderr, err]).subarray(-16384);
      if (out.length) {
        if (stdout.destroyed || stdout.readableLength > 1024 * 1024)
          throw new MacHostBrokerError("codex_output_closed_early", true);
        stdout.push(out);
      }
      if (macHostText(reply, "commandClosed") === "true") {
        confirmExit(reply);
        if (macHostText(reply, "timedOut") !== "false") throw new MacHostBrokerError("codex_timeout", true);
        stdout.push(null);
        return;
      }
      // A stalled consumer must not strand the original scope past its native deadline.
      const blocked = performance.now();
      while (stdout.readableLength >= stdout.readableHighWaterMark && !stopping() && !stdout.destroyed) {
        if (performance.now() - blocked >= 60000) throw new MacHostBrokerError("codex_output_stalled", true);
        await delay(10);
      }
      if (!out.length && !err.length) await delay(20);
    }
  })().catch((error: unknown) => {
    stdout.destroy(new MacHostBrokerError("codex_output_unconfirmed", true));
    throw error;
  }).finally(() => { stdin.destroy(); stop(); });

  const unknown = <R extends "timeout" | "output_error" | "inspection_failed">(reason: R) =>
    ({ kind: "unknown" as const, processGeneration, reason });
  async function terminate(input: { graceMs: number; killWaitMs: number }) {
    if (!finished && !stopping()) {
      stdin.end();
      await within(exited, input.graceMs);
    }
    try {
      if (!await within(seal().then(() => true), input.killWaitMs)) return unknown("timeout");
      if (!groupAbsent) return unknown("inspection_failed");
      return { kind: "process_group_quiesced" as const, verification: "group_absent" as const,
        processGeneration, checkedAt: new Date().toISOString() };
    } catch { return unknown("inspection_failed"); }
  }
  let termination: ReturnType<typeof terminate> | undefined;
  return { drain, confirmClosure, process: {
    processGeneration, nativePid, stdin, stdout, ready: Promise.resolve(), exited,
    readStderr: (redact: (tail: string) => string) => redact(stderr.toString("utf8")),
    terminate: (input: Parameters<typeof terminate>[0]) => termination ??= terminate(input),
    async awaitOutputClosure(input: { timeoutMs: number }) {
      const eof = await within(output, input.timeoutMs);
      if (!eof) return eof === undefined ? unknown("timeout") : unknown("output_error");
      return { kind: "natural_eof" as const, processGeneration, checkedAt: new Date().toISOString() };
    },
  } };
}
