import { isRoutineWorkspaceEdit } from "@repo/permission-policy";
import type { ToolAuthorizationPort } from "@repo/runtime-kernel";
import { WEB_SEARCH_ENDPOINT } from "../tools/WebSearchTool.js";
import { MULTI_EDIT_TOOL_INPUT_SCHEMA } from "../tools/CodingToolRegistry.js";

type Run = Parameters<ToolAuthorizationPort["authorize"]>[0]["run"];
type Resource = { kind: string; targets: string[]; label: string; description: string };

export const grantMinutes = 30;

export async function digest(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Only simple inspection commands are eligible for *explicit* reuse. Never
// derive a shell prefix from a program name or authorize a different argv.
function inspection(tool: string, input: Record<string, unknown>) {
  const cwd = input.cwd ?? ".";
  if (typeof cwd !== "string" || (cwd !== "." && !cwd.split("/").every(
    part => /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part),
  ))) return false;
  const command = tool === "bash" && typeof input.command === "string"
    ? input.command.split(" ")
    : tool === "run_executable" && Array.isArray(input.args)
      ? [input.executable, ...input.args] : [];
  const [binary, verb, ...args] = command;
  if (binary === "/bin/pwd" || binary === "pwd") return command.length === 1;
  if (binary !== "/usr/bin/git" && binary !== "git") return false;
  switch (verb) {
    case "--version": return args.length === 0;
    case "rev-parse": return (args.length === 1 && ["HEAD", "--show-toplevel"].includes(args[0]))
      || (args.length === 2 && args[0] === "--abbrev-ref" && args[1] === "HEAD");
    case "status": return args.every(arg => ["--short", "--branch", "--porcelain", "-s", "-b"].includes(arg));
    case "diff": return args.every(arg => ["--cached", "--staged", "--check", "--stat", "--name-only", "HEAD"].includes(arg));
    case "log": return args.length === 2 && args[0] === "-1" && args[1] === "--oneline";
    default: return false;
  }
}

export function grantResource(tool: string, input: Record<string, unknown>, exactKey: string): Resource | undefined {
  if (isRoutineWorkspaceEdit(tool, input)) {
    const targets = tool === "multi_edit"
      ? MULTI_EDIT_TOOL_INPUT_SCHEMA.parse(input).edits.map(edit => edit.path)
      : [String(input.path)];
    return {
      kind: "replace", targets: [...new Set(targets)],
      label: "Allow edits to these files in this chat",
      description: "Small replacements in the listed files only.",
    };
  }
  if (tool === "web_search") {
    const host = new URL(WEB_SEARCH_ENDPOINT).hostname;
    return {
      kind: WEB_SEARCH_ENDPOINT, targets: [exactKey],
      label: "Allow this search in this chat",
      description: `Only this exact query to ${host}. New queries need approval.`,
    };
  }
  if (inspection(tool, input)) {
    return {
      kind: tool, targets: [exactKey], label: "Allow this command in this chat",
      description: "Same command, arguments and working directory only.",
    };
  }
  if (exactKey.startsWith("grant:v2:github_pr_read:")) {
    return {
      kind: "github_pr_read", targets: [exactKey],
      label: "Allow PR reads in this repository in this chat",
      description: `Read PRs from ${input.owner}/${input.repo} only.`,
    };
  }
  return undefined;
}

// Receipts still bind to exact inputs. A separate resource key allows a new
// replacement in an approved file without broadening the original receipt.
export async function grantKeys(resource: Resource, run: Run, workspaceGrantedAt: string | undefined, revision: number) {
  const scope = [run.userId, run.threadId, run.workspaceId, run.permissionProfileId,
    workspaceGrantedAt ?? run.id, revision ? run.id : null, revision, resource.kind];
  const key = async (target: string | null) => `grant:v3:${await digest(JSON.stringify([...scope, target]))}`;
  // Null cannot alias a file target. Only reviewed replacements are eligible
  // for this distinct decision, even after a workspace-wide grant is saved.
  const keys = await Promise.all(resource.targets.map(key));
  const workspaceEditKey = resource.kind === "replace" ? await key(null) : undefined;
  return { keys, workspaceEditKey };
}
