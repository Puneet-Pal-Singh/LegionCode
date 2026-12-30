import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { isDeviceChat, type HarnessNextSelection } from "@repo/platform-protocol";
import { z } from "zod";
import { parseCodexLoginStatus } from "./local-codex-sign-in";

// Check the same store as exec. Forcing a login method can sign out a user
// whose installed CLI is configured for API billing.
export async function requireChatGPT(executable: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  try {
    const { stdout, stderr } = await promisify(execFile)(executable,
      ["-c", 'cli_auth_credentials_store="file"', "login", "status"],
      { cwd, env, signal, timeout: 5_000, maxBuffer: 8192, killSignal: "SIGKILL" });
    if (parseCodexLoginStatus("", stdout, stderr).state === "chatgpt") return;
  } catch {
    signal.throwIfAborted();
  }
  throw new Error("Patch review requires an installed ChatGPT account");
}

export function patchReviewCommand(route: HarnessNextSelection, env: NodeJS.ProcessEnv & { HOME: string }, scratch: string) {
  const { harness, modelId } = route;
  if (!isDeviceChat(route) || typeof modelId !== "string" || modelId.length > 128) {
    throw new Error("Invalid device review selection");
  }
  if (harness === "codex" && /^(?:gpt-[0-9][a-z0-9]*|o[0-9]+|codex-[a-z0-9]+)(?:[.-][a-z0-9]+)*$/.test(modelId)) {
    const disabled = [
      "shell_tool", "unified_exec", "view_image", "image_generation", "apps", "plugins",
      "hooks", "multi_agent", "multi_agent_v2", "browser_use", "computer_use", "memories",
    ];
    return ["exec", "--ephemeral", "--json", "--ignore-user-config", "--skip-git-repo-check",
      "--sandbox", "read-only", "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
      "-c", 'cli_auth_credentials_store="file"', "-c", "project_doc_max_bytes=0",
      ...disabled.flatMap(feature => ["-c", `features.${feature}=false`]), "--model", modelId, "-"];
  }
  if (harness === "opencode" && /^opencode\/[a-z0-9]+(?:[.-][a-z0-9]+)*-free$/.test(modelId)) {
    // Keep the installed account database. Isolate user config, plugins and the
    // standalone server from both the project and other simultaneous reviews.
    env.XDG_DATA_HOME = join(env.HOME, ".local", "share");
    env.HOME = scratch;
    env.OPENCODE_CONFIG_PROJECT_DISABLE = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      share: "disabled", snapshots: false, update: "disable",
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
      policies: [
        ...["tool.use", "skill.use", "mcp.use", "plugin.use", "provider.use"]
          .map(action => ({ action, resource: "*", effect: "deny" })),
        { action: "provider.use", resource: "opencode", effect: "allow" },
      ],
    });
    return ["--standalone", "run", "--format", "json", "--title", "Patch review", "--model", modelId];
  }
  throw new Error("Unsupported patch review model");
}

const eventSchema = z.object({
  type: z.string(),
  item: z.object({ type: z.string(), text: z.string().optional() }).optional(),
  part: z.object({ text: z.string().optional(), reason: z.string().optional() }).optional(),
  error: z.null().optional(),
});

export function patchReviewAnswer(harness: HarnessNextSelection["harness"], stdout: string) {
  let answer = "";
  let completed = false;
  try {
    for (const line of stdout.split("\n")) {
      if (!line.trim()) continue;
      const event = eventSchema.parse(JSON.parse(line));
      if (completed) throw new Error();
      if (harness === "codex") {
        if (event.type === "thread.started" || event.type === "turn.started") continue;
        if (event.type === "turn.completed") {
          completed = true;
          continue;
        }
        if (!["item.started", "item.completed"].includes(event.type)) throw new Error();
        if (event.item?.type === "reasoning") continue;
        if (event.item?.type !== "agent_message") throw new Error();
        if (event.type === "item.completed") answer = event.item.text ?? "";
      } else if (event.type === "step_start") continue;
      else if (event.type === "text" && event.part?.text) answer += event.part.text;
      else if (event.type === "step_finish" && event.part?.reason === "stop") completed = true;
      else throw new Error();
    }
  } catch {
    // Never surface raw provider diagnostics or JSON fragments to the renderer.
    throw new Error("Device patch review failed");
  }
  return completed ? answer.trim() : "";
}
