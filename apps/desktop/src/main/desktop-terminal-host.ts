import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RuntimeCredentialClient } from "./runtime-credentials";
import { executableIdentity, keyName } from "./agent-key-access";
import type { TerminalLaunch } from "./terminal-profile";
import { resolveLocalAgent } from "./local-agent-executable";
import type { LocalAppServerProcessControl } from "@legioncode/app-server/local-process";
import type { MessagePortMain } from "electron";
import type { IPty } from "node-pty";
import { access, chmod } from "node:fs/promises";
import { constants } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  LOCAL_TERMINAL_LIMIT, TERMINAL_CHUNK_SIZE, TerminalInputSchema, type TerminalEvent, type TerminalOpen,
} from "../shared/desktop-terminal";

type BindWorkspace = NonNullable<LocalAppServerProcessControl["bindWorkspaceFiles"]>;
const OUTPUT_HIGH_WATER = 4 * TERMINAL_CHUNK_SIZE;
const OUTPUT_LOW_WATER = 2 * TERMINAL_CHUNK_SIZE;

// The macOS prebuilt npm helper can be extracted without its executable bit.
async function loadPty() {
  if (process.platform === "darwin") {
    const root = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    if (!root.split("/").includes("app.asar")) {
      const prebuiltHelper = join(root, "prebuilds", `darwin-${process.arch}`, "spawn-helper");
      const builtHelper = join(root, "build", "Release", "spawn-helper");
      const helper = await access(builtHelper).then(() => builtHelper, () => prebuiltHelper);
      await access(helper, constants.X_OK).catch(() => chmod(helper, 0o755));
    }
  }
  return import("node-pty");
}

function terminalArguments({ agent, model, setup }: TerminalOpen, modernOpenCode: boolean): string[] {
  if (setup) {
    if (agent === "opencode" && typeof setup === "string") {
      if (!modernOpenCode) throw new Error("Refresh the OpenCode provider list.");
      return ["auth", "login", setup];
    }
    if (agent === "claude" || agent === "opencode") return ["auth", "login"];
    if (agent === "codex") return ["login"];
    if (agent === "antigravity") return []; // agy starts the interactive Google sign-in flow.
    throw new Error("Unknown sign-in method");
  }
  if (!agent) return ["-l"];
  // An update dialog can take focus after a handoff was inserted. Suppress
  // that startup question for this interactive invocation only.
  const defaults = agent === "codex" ? ["-c", "check_for_update_on_startup=false"] : [];
  if (!model) return defaults;
  if (agent === "opencode") return [...(modernOpenCode ? ["mini"] : []), "--model", model.modelId];
  if (agent === "claude" || agent === "antigravity") return ["--model", model.modelId];
  if (agent !== "codex") throw new Error("This agent selects its own model");
  const args = [...defaults, "--model", model.modelId];
  if (model.effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(model.effort));
  return args;
}

export class DesktopTerminalHost {
  constructor(private readonly credentials: RuntimeCredentialClient) {}
  private readonly sessions = new Map<MessagePortMain, { stop: () => void; finished: Promise<void> }>();
  private stopping = false;
  private failedToReleaseWorkspace = false;

  attach(launch: TerminalLaunch, port: MessagePortMain, bindWorkspace: BindWorkspace): void {
    if (this.stopping || this.sessions.size >= LOCAL_TERMINAL_LIMIT) {
      port.postMessage({ type: "error", id: launch.request.id } satisfies TerminalEvent);
      port.close();
      return;
    }
    const stop = new AbortController();
    port.once("close", () => stop.abort());
    port.start();
    const finished = this.run(launch, port, bindWorkspace, stop).catch(() => {
      this.failedToReleaseWorkspace = true;
      if (!stop.signal.aborted) port.postMessage({ type: "error", id: launch.request.id } satisfies TerminalEvent);
    }).finally(() => {
      this.sessions.delete(port);
      port.close();
    });
    this.sessions.set(port, { stop: () => stop.abort(), finished });
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    const sessions = [...this.sessions.values()];
    for (const session of sessions) session.stop();
    await Promise.all(sessions.map((session) => session.finished));
    if (this.failedToReleaseWorkspace) throw new Error("Terminal workspace could not be released");
  }

  private async run({ request, profile }: TerminalLaunch, port: MessagePortMain, bindWorkspace: BindWorkspace, stop: AbortController) {
    let binding: Awaited<ReturnType<BindWorkspace>> | undefined;
    let terminal: IPty | undefined;
    let exit: Promise<void> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const notify = (event: TerminalEvent) => {
      if (stop.signal.aborted) return;
      try {
        port.postMessage(event);
      } catch {
        stop.abort();
      }
    };
    const interrupt = () => {
      if (!terminal || killTimer) return;
      terminal.resume();
      terminal.kill();
      killTimer = setTimeout(() => terminal?.kill("SIGKILL"), 800);
      killTimer.unref();
    };
    const { id } = request;
    try {
      const { spawn } = await loadPty();
      stop.signal.throwIfAborted();
      binding = await bindWorkspace(request.workspaceId);
      const { signal, filesystemRoot, workspace } = binding;
      if (workspace.grantedAt !== request.grantedAt || workspace.readiness !== "ready")
        throw new Error("Workspace access changed");
      stop.signal.throwIfAborted();
      signal.throwIfAborted();
      binding.assertCurrent();
      const user = userInfo();
      const shell = user.shell && isAbsolute(user.shell) ? user.shell : "/bin/sh";
      const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
        value !== undefined && /^(PATH|TMPDIR|LANG|LC_[A-Z_]+)$/.test(key)));
      const agent = request.agent && await resolveLocalAgent(request.agent, user.homedir, env.PATH, filesystemRoot, profile);
      if (agent === null) {
        notify({ type: "agent_missing", id });
        return;
      }
      binding.assertCurrent();
      stop.signal.throwIfAborted();
      signal.throwIfAborted();
      let modernOpenCode = false;
      if (agent && request.agent === "opencode" && (request.model || profile?.grant || typeof request.setup === "string")) {
        const { stdout } = await promisify(execFile)(agent.executable, ["--version"], {
          cwd: user.homedir, env: { HOME: user.homedir, PATH: agent.path, NO_COLOR: "1" },
          signal: stop.signal, timeout: 6000, maxBuffer: 4096,
        });
        const major = stdout.trim().match(/(?:^|\s)v?(\d+)\.\d+\.\d+/)?.[1];
        if (!major) throw new Error("Could not identify OpenCode version.");
        modernOpenCode = Number(major) >= 2;
        binding.assertCurrent();
        signal.throwIfAborted();
        stop.signal.throwIfAborted();
      }
      const args = terminalArguments(request, modernOpenCode);
      if (request.agent === "claude" && !request.setup && profile?.chrome) args.push("--chrome");
      let home = user.homedir;
      if (profile?.grant && agent && request.agent) {
        try {
          const { identity, references } = profile.grant;
          if (executableIdentity(agent.executable) !== identity) throw new Error();
          for (const ref of references) {
            const name = keyName(request.agent, ref.providerId);
            const credential = await this.credentials.acquireRuntimeCredential(ref, stop.signal);
            if (!credential || credential.connectionConfig) throw new Error();
            env[name] = credential.apiKey;
          }
          if (modernOpenCode) args.unshift("--standalone");
          if (request.agent === "antigravity") {
            if (!profile.geminiHome) throw new Error();
            home = profile.geminiHome;
          }
          if (request.agent === "codex") args.push(
            "-c", 'model_provider="legion_openai"',
            "-c", 'model_providers.legion_openai={name="OpenAI",base_url="https://api.openai.com/v1",env_key="LEGIONCODE_OPENAI_KEY",wire_api="responses"}',
          );
          if (executableIdentity(agent.executable) !== identity) throw new Error();
        } catch {
          notify({ type: "agent_access_changed", id });
          return;
        }
        binding.assertCurrent();
        stop.signal.throwIfAborted();
        signal.throwIfAborted();
      }
      terminal = spawn(agent?.executable ?? shell, args, {
        cwd: filesystemRoot, name: "xterm-256color", cols: request.cols, rows: request.rows,
        env: { ...env, ...(agent && { PATH: agent.path, ...(agent.codexHome && { CODEX_HOME: agent.codexHome }) }), HOME: home, USER: user.username, LOGNAME: user.username, SHELL: shell,
          TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "LegionCode" },
      });
      const running = terminal;
      exit = new Promise<void>((resolve) => running.onExit(({ exitCode }) => {
        notify({ type: "exit", id, exitCode });
        resolve();
      }));
      let outstanding = 0;
      let outputPaused = false;
      running.onData((data) => {
        if (stop.signal.aborted) return;
        outstanding += data.length;
        for (let offset = 0; offset < data.length; offset += TERMINAL_CHUNK_SIZE)
          notify({ type: "output", id, data: data.slice(offset, offset + TERMINAL_CHUNK_SIZE) });
        if (!outputPaused && outstanding >= OUTPUT_HIGH_WATER) {
          outputPaused = true;
          running.pause();
        }
      });
      stop.signal.addEventListener("abort", interrupt, { once: true });
      signal.addEventListener("abort", interrupt, { once: true });
      port.on("message", ({ data }) => {
        const command = TerminalInputSchema.safeParse(data);
        if (!command.success || command.data.id !== id || signal.aborted || stop.signal.aborted) return;
        try {
          switch (command.data.operation) {
            case "write": running.write(command.data.data); break;
            case "resize": running.resize(command.data.cols, command.data.rows); break;
            case "ack":
              outstanding = Math.max(0, outstanding - command.data.size);
              if (outputPaused && outstanding < OUTPUT_LOW_WATER) {
                outputPaused = false;
                running.resume();
              }
              break;
            case "close": stop.abort(); break;
          }
        } catch {
          notify({ type: "error", id });
          stop.abort();
        }
      });
      notify({ type: "ready", id });
      await exit;
    } catch {
      notify({ type: "error", id });
      interrupt();
      await exit;
    } finally {
      clearTimeout(killTimer);
      terminal = undefined;
      stop.signal.removeEventListener("abort", interrupt);
      binding?.signal.removeEventListener("abort", interrupt);
      await binding?.close();
    }
  }
}
