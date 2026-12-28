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

export function grantResource(tool: string, input: Record<string, unknown>, exactKey: string, issueBinding?: string): Resource | undefined {
  if (isRoutineWorkspaceEdit(tool, input)) {
    const targets = tool === "multi_edit"
      ? MULTI_EDIT_TOOL_INPUT_SCHEMA.parse(input).edits.map(edit => edit.path)
      : [String(input.path)];
    return {
      kind: "replace", targets: [...new Set(targets)],
      label: "Allow edits to the listed files",
      description: "Small replacements in the listed files only.",
    };
  }
  if (tool === "web_search") {
    const host = new URL(WEB_SEARCH_ENDPOINT).hostname;
    return {
      kind: WEB_SEARCH_ENDPOINT, targets: [exactKey],
      label: "Allow this search again",
      description: `Only this exact query to ${host}. New queries need approval.`,
    };
  }
  if (inspection(tool, input)) {
    return {
      kind: tool, targets: [exactKey], label: "Allow this command again",
      description: "Same command, arguments and working directory only.",
    };
  }
  // Only the registered API read routes participate. Keep CLI operations,
  // log downloads and mutations single-use, even for this same repository.
  if (typeof input.owner !== "string" || typeof input.repo !== "string") return undefined;
  const repository = `${input.owner}/${input.repo}`;
  const target = repository.toLowerCase();
  switch (tool) {
    case "github_pr_list":
    case "github_pr_get":
    case "github_pr_files_get":
    case "github_pr_checks_get":
      return {
        kind: "github_pr_read", targets: [target],
        label: "Allow PR reads in this repository",
        description: `Read PRs, patches and checks from ${repository} only.`,
      };
    case "github_issue_get":
      if (!issueBinding) return undefined;
      return {
        kind: tool, targets: [`${target}#${input.number}:${issueBinding}`],
        label: "Allow reads of this issue",
        description: `Read all pages of ${repository}#${input.number} only.`,
      };
    case "github_actions_run_get":
      return {
        kind: tool, targets: [`${target}#${input.actionsRunId}`],
        label: "Allow status checks for this workflow run",
        description: `Check run ${input.actionsRunId} in ${repository} only. Job logs still ask.`,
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
