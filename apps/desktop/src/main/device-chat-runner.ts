import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { LocalNativeRuntimeOptions } from "@legioncode/app-server/local-native-runtime";
import type { HarnessNextSelection } from "@repo/platform-protocol";
import { patchReviewAnswer, patchReviewCommand, requireChatGPT } from "./device-patch-review";
import { agentBinary, readDeviceProfile } from "./device-profile";
import { resolveLocalAgent } from "./local-agent-executable";

function command({ harness, modelId }: HarnessNextSelection, env: NodeJS.ProcessEnv): string[] {
  switch (harness) {
    case "codex":
      return ["exec", "--ephemeral", "--json", "--ignore-user-config", "--sandbox", "read-only",
        "-c", 'cli_auth_credentials_store="file"', "-c", 'approval_policy="never"', "--model", modelId, "-"];
    case "claude":
      return ["--print", "--output-format", "text", "--permission-mode", "dontAsk",
        "--tools", "Read,Glob,Grep", "--model", modelId];
    case "opencode":
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: {
        "*": "deny", read: "allow", glob: "allow", grep: "allow", external_directory: "deny",
      } });
      return ["run", "--agent", "plan", "--model", modelId];
    default:
      throw new Error("No noninteractive device adapter");
  }
}

function finalAnswer(harness: HarnessNextSelection["harness"], stdout: string) {
  if (harness !== "codex") return stdout.trim();
  let answer = "";
  let completed = false;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.type === "item.completed" && event.item?.type === "agent_message" &&
        typeof event.item.text === "string") answer = event.item.text;
    if (event.type === "turn.completed") completed = true;
  }
  return completed ? answer.trim() : "";
}

// Prompt text travels on stdin only. Neither provider keys nor the parent's
// environment, transcript, or Cloud assignment are handed to a CLI.
export function deviceChatRunner(root: string): NonNullable<LocalNativeRuntimeOptions["runDeviceChat"]> {
  return async (route, prompt, binding, signal, purpose?: "patch-review") => {
    signal.throwIfAborted();
    const { harness } = route;
    const { homedir, username } = userInfo();
    const expand = (name: string) => name.startsWith("~/") ? join(homedir, name.slice(2)) : name;
    const { prefs } = readDeviceProfile(root, harness);
    const binary = agentBinary(harness, homedir, expand(prefs.binary));
    if (!prefs.enabled || !binary || prefs.hidden.includes(route.modelId)) throw new Error("Agent unavailable");
    const agent = await resolveLocalAgent(harness, homedir, process.env.PATH, binding.filesystemRoot, {
      binary, codexHome: harness === "codex" ? expand(prefs.shadow || prefs.home) || undefined : undefined,
    });
    if (!agent) throw new Error("Agent unavailable");
    const env = { HOME: homedir, USER: username, LOGNAME: username, PATH: agent.path,
      LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR, NO_COLOR: "1", CODEX_HOME: agent.codexHome };
    const scratch = purpose === "patch-review" ? await mkdtemp(join(tmpdir(), "legion-review-")) : undefined;
    try {
      const cwd = scratch ? join(scratch, "work") : binding.filesystemRoot;
      if (scratch) await mkdir(cwd, { mode: 0o700 });
      const args = scratch ? patchReviewCommand(route, env, scratch) : command(route, env);
      const active = scratch ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : signal;
      if (scratch && harness === "codex") await requireChatGPT(agent.executable, cwd, env, active);
      binding.assertCurrent();
      active.throwIfAborted();
      const output = await runCommand(agent.executable, args, cwd, env, prompt, active);
      active.throwIfAborted();
      const answer = scratch ? patchReviewAnswer(harness, output) : finalAnswer(harness, output);
      if (!answer || answer.length > 64_000) throw new Error("Missing or oversized agent reply");
      return answer;
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  };
}

function runCommand(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv,
  prompt: string, signal: AbortSignal) {
  const group = process.platform !== "win32";
  const child = spawn(executable, args, {
    cwd, env, detached: group, stdio: ["pipe", "pipe", "ignore"],
  });
  return new Promise<string>((resolve, reject) => {
    let text = "";
    let failed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function kill(name: NodeJS.Signals) {
      if (!child.pid) return;
      try {
        if (group) process.kill(-child.pid, name);
        else child.kill(name);
      } catch { /* close remains the only confirmation */ }
    }
    function stop() {
      if (failed) return;
      failed = true;
      kill("SIGTERM");
      timer = setTimeout(() => kill("SIGKILL"), 1000);
    }
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (text.length + chunk.length > 4_000_000) stop();
      else if (!failed) text += chunk;
    });
    child.once("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (code === 0 && !failed) resolve(text);
      else reject(new Error("Device chat stopped"));
    });
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.end(prompt + "\n");
  });
}
