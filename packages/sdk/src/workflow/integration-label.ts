import type { WorkflowItem } from "./turn-workflow-projection.js";

const get = ["Get", "Getting", "Got"] as const;
type Action = [verbs: readonly [string, string, string], subject: string, preposition: string];
const fetchVerbs = ["Fetch", "Fetching", "Fetched"] as const;
const actions = new Map<string, Action>([
  ["fetch_file", [fetchVerbs, "file", ""]],
  ["get_file_contents", [fetchVerbs, "file", ""]],
  ["fetch_commit", [fetchVerbs, "commit", "for"]],
  ["fetch_pr_comments", [fetchVerbs, "pull request comments", "for"]],
  ["fetch_pr_patch", [fetchVerbs, "pull request patch", "for"]],
  ["fetch_issue_comments", [fetchVerbs, "issue comments", "for"]],
  ["get_pr_diff", [get, "pull request diff", "for"]],
  ["github_pr_get", [get, "pull request info", "for"]],
  ["github_pr_list", [["List", "Listing", "Listed"], "pull requests", "for"]],
  ["github_pr_files_get", [get, "changed files", "for"]],
  ["github_pr_checks_get", [get, "checks", "for"]],
  ["github_review_threads_get", [get, "review threads", "for"]],
  ["github_issue_get", [get, "issue info", "for"]],
  ["github_actions_run_get", [get, "workflow run", "for"]],
  ["github_actions_job_logs_get", [get, "job logs", "for"]],
  ["github_cli_pr_comment", [["Add", "Adding", "Added"], "comment", "on"]],
  ["github_pr_update", [["Update", "Updating", "Updated"], "pull request", "on"]],
  ["github_pr_merge", [["Merge", "Merging", "Merged"], "pull request", "on"]],
  ["git_create_pull_request", [["Open", "Opening", "Opened"], "pull request", "on"]],
]);

const githubOperations = new Map([
  ["github_cli_pr_checks_get", "github_pr_checks_get"],
  ["github_cli_actions_run_get", "github_actions_run_get"],
  ["github_cli_actions_job_logs_get", "github_actions_job_logs_get"],
  ["get_pr_info", "github_pr_get"],
  ["fetch_pr", "github_pr_get"],
  ["create_pull_request", "git_create_pull_request"],
  ["merge_pull_request", "github_pr_merge"],
  ["update_pull_request", "github_pr_update"],
  ["get_issue", "github_issue_get"],
  ["fetch_issue", "github_issue_get"],
  ["list_pull_request_review_threads", "github_review_threads_get"],
  ["list_pr_changed_filenames", "github_pr_files_get"],
  ["fetch_workflow_job_logs", "github_actions_job_logs_get"],
]);

// Use the requested operation for failures. The result below the row explains
// the error and interrupted/declined calls already have a status badge.
export function formatIntegrationLabel(item: WorkflowItem, integration: string, tool: string): string {
  const state = item.status === "completed" ? 2 : item.status === "active" ? 1 : 0;
  const name = integration === "GitHub" ? tool.replace(/^github\./u, "") : tool;
  if (name === "web_search" || name === "search_service.web_run" ||
      (integration === "search_service" && name === "web_run")) {
    const query = item.toolName === "web_search" ? item.inputSummary?.trim() : null;
    return ["Search", "Searching", "Searched"][state] + " the web" + (query ? " for " + query : "");
  }
  const operation = githubOperations.get(name) ?? name;
  const known = integration === "GitHub" ? actions.get(operation) : undefined;
  if (known) {
    const [verbs, subject, preposition] = known;
    const label = verbs[state] + " " + subject;
    if (operation === "git_create_pull_request" && item.integrationTitle)
      return label + ' "' + item.integrationTitle + '"';
    return preposition && item.integrationTarget ? label + " " + preposition + " " + item.integrationTarget : label;
  }
  const words = name.replace(/^(?:github_(?:cli_)?|cloud_environment_)/u, "").split(/[._-]+/u);
  const verb = words[0];
  const verbs = verb === "get" ? get : verb === "fetch" ? fetchVerbs :
    verb === "list" ? ["List", "Listing", "Listed"] : verb === "search" ? ["Search", "Searching", "Searched"] : null;
  if (verbs && words.length > 1) return [verbs[state], ...words.slice(1)].join(" ");
  const action = words.join(" ").trim();
  return !action || action === "mcp call" ? integration : action.charAt(0).toUpperCase() + action.slice(1);
}
