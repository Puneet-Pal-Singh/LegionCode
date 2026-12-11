import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import type {
  LocalBuildHookConnection, LocalBuildHookEvent,
} from "@legioncode/app-server/local-native-runtime";
import { activeConnection, appendTranscript, type EntireConnection } from "./entire-agent-legioncode.mjs";

const commands = {
  SessionStart: "session-start", UserPromptSubmit: "user-prompt-submit", Stop: "stop",
} as const;

/** The host only invokes a locally enrolled Entire CLI. Neither the workspace
 * nor the renderer can select the binary, command line or environment. */
export const connectEntireHooks: LocalBuildHookConnection = async binding => {
  const root = binding.filesystemRoot;
  let connection: EntireConnection | null;
  try { connection = await activeConnection(root); }
  catch {
    // The settings panel reports stale grants. Never run a changed executable.
    return null;
  }
  if (!connection) return null;
  let pending: Promise<void> | undefined;
  let prompt: "idle" | "attempted" | "recorded" = "idle";
  const verify = async (signal: AbortSignal) => {
    const [current, named, held] = await Promise.all([
      activeConnection(root), lstat(root), binding.rootDirectory.stat(),
    ]);
    signal.throwIfAborted();
    binding.signal.throwIfAborted();
    binding.assertSettlementCurrent();
    if (!current || current.root !== root || current.dir !== connection.dir ||
        current.entire !== connection.entire || current.path !== connection.path ||
        !named.isDirectory() || named.dev !== held.dev || named.ino !== held.ino)
      throw new Error("Entire integration changed during the turn.");
    return current;
  };

  async function deliver(input: LocalBuildHookEvent, signal: AbortSignal) {
    const event = input.name === "UserPromptSubmit" && !input.prompt.trim()
      ? { ...input, prompt: "[Image omitted]" }
      : input;
    const current = await verify(signal);
    const timestamp = new Date().toISOString();
    const send = async () => {
      const target = await verify(signal);
      // A timeout can occur after Entire has accepted the event. Remember
      // that we owe the session a Stop even if writing the transcript fails.
      if (event.name === "UserPromptSubmit") prompt = "attempted";
      await invoke(target, event, timestamp, AbortSignal.any([signal, binding.signal]));
    };
    if (event.name === "SessionStart") {
      // A thread can span multiple admitted turns. Only announce it once.
      if (await appendTranscript(current.dir, event.threadId, []) === 0) await send();
    } else if (event.name === "UserPromptSubmit") {
      await send();
      await verify(signal);
      await appendTranscript(current.dir, event.threadId, [{
        type: "user", timestamp, message: { role: "user", content: event.prompt },
      }]);
      prompt = "recorded";
    } else {
      if (prompt === "idle") throw new Error("No prompt was delivered to Entire.");
      try {
        if (prompt !== "recorded") throw new Error("Entire prompt capture was incomplete.");
        await appendTranscript(current.dir, event.threadId, [{
          type: "assistant", timestamp, stop_reason: event.reason, modified_files: event.files,
          message: { role: "assistant", id: event.turnId, content: [{ type: "text", text: event.output }] },
        }]);
      } finally {
        // Recheck consent and stay within the Stop handler's timeout.
        await send();
      }
    }
  }
  return {
    id: "entire",
    displayName: "Entire",
    async deliver(event, signal) {
      if (pending) throw new Error("Previous Entire request is still closing.");
      const operation = deliver(event, signal);
      pending = operation;
      try { await operation; } finally { pending = undefined; }
    },
    async drain() { await pending?.then(() => undefined, () => undefined); },
  };
};

function invoke(
  connection: EntireConnection, event: LocalBuildHookEvent, timestamp: string, signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(connection.entire, ["hooks", "legioncode", commands[event.name]], {
      cwd: connection.root,
      env: { HOME: homedir(), PATH: connection.path, LANG: "en_US.UTF-8", GIT_TERMINAL_PROMPT: "0" },
      stdio: ["pipe", "ignore", "ignore"], shell: false, detached: true,
    });
    const cancel = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); }
      catch { child.kill("SIGKILL"); }
    };
    signal.addEventListener("abort", cancel, { once: true });
    let failed = false;
    child.once("error", () => { failed = true; });
    child.stdin.on("error", () => { failed = true; });
    child.once("close", code => {
      signal.removeEventListener("abort", cancel);
      if (code === 0 && !failed && !signal.aborted) resolve();
      else reject(new Error("Entire hook delivery failed."));
    });
    child.stdin.end(JSON.stringify({
      session_id: event.threadId, turn_id: event.turnId, model: event.model, timestamp,
      ...(event.name === "UserPromptSubmit" ? { prompt: event.prompt } : {}),
    }));
  });
}
