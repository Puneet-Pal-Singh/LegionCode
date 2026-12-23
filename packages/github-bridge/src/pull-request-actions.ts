import { GitHubAPIClient, GitHubAPIError, PullRequestStateError } from "./api.js";

type Request = { owner: string; repo: string; number: number } & (
  | { action: "github_pr_attach" }
  | { action: "github_pr_update"; title?: string; body?: string; base?: string; state?: "open" | "closed" }
  | { action: "github_pr_merge"; expectedHeadSha: string; mergeMethod: "merge" | "squash" | "rebase" }
);

const sha = /^[a-f0-9]{40}$/i;

/** Only canonical links and bounded state cross the host boundary. Never retry a write. */
export async function runPullRequestAction(token: string, repository: string, input: Request, signal: AbortSignal) {
  const { owner, repo, number, action } = input;
  const name = owner + "/" + repo;
  if (!token || ![owner, repo].every(s => /^[a-z0-9_.-]{1,100}$/i.test(s) && s !== "." && s !== "..") ||
      repository.toLowerCase() !== name.toLowerCase() || !Number.isSafeInteger(number) || number < 1)
    throw new PullRequestStateError("Select the GitHub repository for this pull request.");
  const url = `https://github.com/${name}/pull/${number}`;
  const client = new GitHubAPIClient(token);
  signal.throwIfAborted();
  try {
    if (action === "github_pr_merge") {
      if (!sha.test(input.expectedHeadSha)) throw new PullRequestStateError("A reviewed head SHA is required.");
      const result = await client.mergePullRequest(owner, repo, number, input.expectedHeadSha, input.mergeMethod, signal);
      if (result.merged !== true || !sha.test(result.sha))
        throw new PullRequestStateError("GitHub did not confirm the merge. Inspect the pull request before retrying.");
      return { url, number, merged: true, sha: result.sha };
    }
    const pr = action === "github_pr_update"
      ? await client.updatePullRequest(owner, repo, number,
        { title: input.title, body: input.body, base: input.base, state: input.state }, signal)
      : await client.getPullRequest(owner, repo, number, signal);
    return verifiedPullRequestResult(input, { ...pr, htmlUrl: pr.html_url });
  } catch (error) {
    if (error instanceof PullRequestStateError) throw error;
    if (error instanceof GitHubAPIError) {
      if (error.status === 409) throw new PullRequestStateError("The pull request head changed. Review the new commit before merging.");
      if (error.status < 500) throw new PullRequestStateError(`GitHub declined the request (HTTP ${error.status}). Check access, branch rules and pull request state.`);
    }
    throw new PullRequestStateError("GitHub did not confirm the operation. Check the pull request before retrying.");
  }
}

// Desktop already has a scoped repository reader. Verification needs no write credential.
export function verifiedPullRequestResult(
  input: Exclude<Request, { action: "github_pr_merge" }>,
  pr: { number: number; htmlUrl: string; head: { sha: string }; state: string; draft: boolean },
) {
  const { owner, repo, number, action } = input;
  const url = `https://github.com/${owner}/${repo}/pull/${number}`;
  if (pr.number !== number || pr.htmlUrl.toLowerCase() !== url.toLowerCase() ||
    !sha.test(pr.head.sha) || !["open", "closed"].includes(pr.state) || typeof pr.draft !== "boolean")
    throw new PullRequestStateError("GitHub returned an unexpected pull request. Verify it before continuing.");
  return { url, number, state: pr.state, draft: pr.draft, headSha: pr.head.sha,
    ...(action === "github_pr_attach" ? { artifact: { kind: "github_pull_request", url } } : {}) };
}
