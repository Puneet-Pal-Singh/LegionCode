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

const githubOperations = new Map([
  ["get_pr_info", "github_pr_get"],
  ["fetch_pr", "github_pr_get"],
  ["create_pull_request", "git_create_pull_request"],
  ["merge_pull_request", "github_pr_merge"],
  ["update_pull_request", "github_pr_update"],
  ["get_issue", "github_issue_get"],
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
  const invocation = integrationInvocation(item);
  const operation = integration === "GitHub" && invocation?.server
    ? githubOperations.get(invocation.tool.replace(/^github\./u, ""))
    : item.toolName;
  const known = actions.get(operation ?? "");
  if (known) {
    const [verbs, subject, preposition] = known;
    return verbs[state] + " " + subject + (target ? " " + preposition + target : "") + suffix;
  }
  const action = invocation?.server ? invocation.tool.replaceAll("_", " ")
    : item.safeSummary || item.toolName?.replace(/^github_/u, "").replaceAll("_", " ");
  return `${integration} · ${action || "Integration"}${target}${suffix}`;
}
