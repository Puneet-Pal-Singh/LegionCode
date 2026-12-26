import type { LocalCommandHookConnection, LocalCommandHookTarget } from "@legioncode/app-server/local-native-runtime";
import { observerToolPattern } from "@legioncode/sdk";
import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { relative, sep } from "node:path";
import { inspectHookExecutable } from "./hook-executable";
import type { LocalObserverStore } from "./local-observers";

/** HookRunner owns the deadline. Its abort signal also covers preflight and child teardown. */
export function commandHookConnection(store: LocalObserverStore): LocalCommandHookConnection {
  return binding => {
    let pending: Promise<void> | undefined;
    const deliver: LocalCommandHookTarget["deliver"] = async (definition, pin, event, cancellation) => {
      const signal = AbortSignal.any([binding.signal, cancellation]);
      signal.throwIfAborted();
      binding.assertCurrent();
      const root = binding.filesystemRoot;
      if (event.cwd !== root || event.hook_event_name !== definition.eventName ||
          (event.tool_name !== undefined && !observerToolPattern.test(event.tool_name)))
        throw new Error("Invalid command hook event.");

      // Recheck the grant and exact enrollment. A disabled, replaced or removed
      // command must not run from an earlier snapshot of this turn's registry.
      const [rows, home] = await Promise.all([
        store.load(binding.workspace), realpath(homedir()), binding.assertReadCurrent(),
      ]);
      const current = rows.find(row => row.handlerId === definition.handlerId);
      if (!current?.enabled || current.source !== definition.source ||
          current.eventName !== definition.eventName || current.configurationKey !== definition.configurationKey ||
          current.timeoutMs !== definition.timeoutMs || current.order !== definition.order ||
          !current.command || current.command.path !== pin.path || current.command.sha256 !== pin.sha256 ||
          !outside(root, home) || !outside(root, pin.path))
        throw new Error("Command hook enrollment changed.");

      signal.throwIfAborted();
      const actual = await inspectHookExecutable(pin.path);
      signal.throwIfAborted();
      binding.assertCurrent();
      if (actual.path !== pin.path || actual.sha256 !== pin.sha256)
        throw new Error("The approved hook executable changed.");
      await invoke(actual.path, home, JSON.stringify(event) + "\n", signal);
    };
    return {
      async deliver(...args) {
        if (pending) throw new Error("Previous hook command is still closing.");
        pending = deliver(...args);
        try { await pending; } finally { pending = undefined; }
      },
      async drain() { await pending?.catch(() => undefined); },
    };
  };
}

function outside(root: string, path: string) {
  const child = relative(root, path);
  return child === ".." || child.startsWith(".." + sep);
}

function invoke(path: string, home: string, input: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, [], {
      shell: false, detached: true, cwd: home,
      env: { HOME: home, LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      stdio: ["pipe", "ignore", "ignore"],
    });
    const stopGroup = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); }
      catch { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
    };
    let failed = false;
    signal.addEventListener("abort", stopGroup, { once: true });
    child.once("error", () => { failed = true; });
    child.stdin.on("error", () => { failed = true; });
    // Commands are synchronous observers. Reap background work in the same
    // process group even if its leader exits before the runner's deadline.
    child.once("exit", () => {
      signal.removeEventListener("abort", stopGroup);
      stopGroup();
    });
    child.once("close", code => {
      signal.removeEventListener("abort", stopGroup);
      if (code === 0 && !failed && !signal.aborted) resolve();
      else reject(new Error("Hook command did not complete successfully."));
    });
    child.stdin.end(input);
  });
}
