import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir as processHome, userInfo } from "node:os";
import { join } from "node:path";
import type { LocalNativeRuntimeOptions } from "@legioncode/app-server/local-native-runtime";
import type { HarnessNextSelection } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import type { RuntimeCredentialClient } from "./runtime-credentials";
import { PatchReviewError, runClaudePatchReview, codexPatchReview, runOpenCodePatchReview } from "@legioncode/app-server/local-harness";
import { bundledAgentPath } from "./local-harness-turns";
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
export function deviceChatRunner(root: string, credentials: RuntimeCredentialClient): NonNullable<LocalNativeRuntimeOptions["runDeviceChat"]> {
  return async (route, prompt, binding, signal, review, onStarted) => {
    const { harness } = route;
    const { username } = userInfo();
    const homedir = processHome();
    const expand = (name: string) => name.startsWith("~/") ? join(homedir, name.slice(2)) : name;
    const { prefs } = readDeviceProfile(root, harness);
    if (review) {
      binding.assertCurrent();
      signal.throwIfAborted();
      if (review.expectedAccount === null && prompt !== "") throw new PatchReviewError("account");
      if (!prefs.enabled) throw new PatchReviewError("disabled");
      if (prefs.hidden.includes(route.modelId)) throw new PatchReviewError("hidden");
      const checked = async (answer: Promise<string>) => {
        const result = await answer;
        await binding.assertReadCurrent();
        signal.throwIfAborted();
        const current = readDeviceProfile(root, harness).prefs;
        if (!current.enabled || current.hidden.includes(route.modelId) ||
            current.home !== prefs.home || current.shadow !== prefs.shadow)
          throw new PatchReviewError("account");
        return result;
      };
      if (harness === "claude") {
        // Only a directly configured Anthropic account can fund the SDK call.
        const provider = ProviderIdSchema.parse("anthropic");
        const reference = await credentials.captureRuntimeCredentialReference(provider, signal);
        if (!reference || reference.providerId !== provider) throw new PatchReviewError("account");
        const fingerprint = createHash("sha256").update(JSON.stringify(reference)).digest("hex");
        if (review.expectedAccount === null) return fingerprint;
        if (fingerprint !== review.expectedAccount) throw new PatchReviewError("account");
        const credential = await credentials.acquireRuntimeCredential(reference, signal);
        if (!credential?.apiKey || credential.connectionConfig !== undefined) throw new PatchReviewError("account");
        await binding.assertReadCurrent();
        signal.throwIfAborted();
        const answer = await checked(runClaudePatchReview(bundledAgentPath("claude"), credential.apiKey, route.modelId, prompt, signal, onStarted));
        const current = await credentials.captureRuntimeCredentialReference(provider, signal);
        if (!current || createHash("sha256").update(JSON.stringify(current)).digest("hex") !== fingerprint)
          throw new PatchReviewError("account");
        return answer;
      }
      if (harness === "opencode") {
        // Free reviews use the pinned server, never the interactive CLI or its environment.
        let executable: string;
        try {
          executable = bundledAgentPath(harness);
        } catch {
          throw new PatchReviewError("runtime");
        }
        if (review.expectedAccount === null) return "public-free";
        if (review.expectedAccount !== "public-free") throw new PatchReviewError("account");
        return checked(runOpenCodePatchReview(executable, {}, route.modelId, prompt, signal, onStarted));
      }
      if (harness !== "codex") throw new PatchReviewError("runtime");
      const env = { HOME: homedir, CODEX_HOME: expand(prefs.shadow || prefs.home) || join(homedir, ".codex"),
        PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", NO_COLOR: "1" };
      return checked(codexPatchReview(bundledAgentPath("codex"), env, route.modelId, prompt,
        signal, review.expectedAccount, onStarted));
    }
    const binary = agentBinary(harness, homedir, expand(prefs.binary));
    if (!prefs.enabled || !binary || prefs.hidden.includes(route.modelId)) {
      throw new Error("Agent unavailable");
    }
    const agent = await resolveLocalAgent(harness, homedir, process.env.PATH, binding.filesystemRoot, {
      binary, codexHome: harness === "codex" ? expand(prefs.shadow || prefs.home) || undefined : undefined,
    });
    if (!agent) {
      throw new Error("Agent unavailable");
    }
    const env: NodeJS.ProcessEnv = { HOME: homedir, USER: username, LOGNAME: username, PATH: agent.path,
      LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR, NO_COLOR: "1", CODEX_HOME: agent.codexHome };
    const args = command(route, env);
    binding.assertCurrent();
    signal.throwIfAborted();
    const group = process.platform !== "win32";
    const child = spawn(agent.executable, args, {
      cwd: binding.filesystemRoot, env, detached: group, stdio: ["pipe", "pipe", "ignore"],
    });
    const output = await new Promise<string>((resolve, reject) => {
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
    signal.throwIfAborted();
    const answer = finalAnswer(harness, output);
    if (!answer || answer.length > 64_000) throw new Error("Missing or oversized agent reply");
    return answer;
  };
}
