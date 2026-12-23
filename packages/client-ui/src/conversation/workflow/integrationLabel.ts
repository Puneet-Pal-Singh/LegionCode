import { integrationInvocation, pullRequestAttachment, toolIntegrationName, type WorkflowItem } from "@legioncode/sdk";

const get = ["Get", "Getting", "Got"] as const;
type Action = [verbs: readonly [string, string, string], subject: string, preposition: string];
const actions = new Map<string, Action>([
  ["github_pr_get", [get, "pull request info", "for"]],
  ["github_pr_list", [["List", "Listing", "Listed"], "pull requests", "for"]],
  ["github_pr_files_get", [get, "changed files", "for"]],
  ["github_pr_checks_get", [get, "checks", "for"]],
  ["github_review_threads_get", [get, "review threads", "for"]],
  ["github_issue_get", [get, "issue info", "for"]],
  ["github_actions_run_get", [get, "workflow run", "for"]],
  ["github_actions_job_logs_get", [get, "job logs", "for"]],
  ["github_pr_update", [["Update", "Updating", "Updated"], "pull request", "on"]],
  ["github_pr_merge", [["Merge", "Merging", "Merged"], "pull request", "on"]],
  ["git_create_pull_request", [["Open", "Opening", "Opened"], "pull request", "on"]],
]);

export function integrationLabel(item: WorkflowItem): string | null {
  if (item.toolName === "github_pr_attach") {
    if (pullRequestAttachment(item)) return "Attached artifact";
    return item.status === "active" ? "Attaching artifact" : "Artifact not attached";
  }
  const integration = toolIntegrationName(item);
  if (!integration) return null;
  const target = item.integrationTarget ? " " + item.integrationTarget : "";
  const state = item.status === "completed" ? 2 : item.status === "active" ? 1 : 0;
  const suffix = state ? "" : " · " + item.status;
  const known = actions.get(item.toolName ?? "");
  if (known) {
    const [verbs, subject, preposition] = known;
    return verbs[state] + " " + subject + (target ? " " + preposition + target : "") + suffix;
  }
  const operation = integrationInvocation(item)?.tool;
  const action = item.toolFamily === "mcp" ? operation?.replaceAll("_", " ")
    : item.safeSummary || item.toolName?.replace(/^github_/u, "").replaceAll("_", " ");
  return `${integration} · ${action || "Integration"}${target}${suffix}`;
}
