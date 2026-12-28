import { AppServerClientError, AppServerTransportError } from "@legioncode/sdk";
export { PairedDraft } from "./DraftReviewForm.js";
import { TurnIdSchema, type TurnDiffPayload } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";

export type WorkspaceTarget = { fullName: string; branch?: string };
type Fields = { title: string; authorName: string; authorEmail: string; body: string };
export type DraftReview = {
  repository: string;
  branch: string;
  sha: string;
  workspace: boolean;
  title: string;
  retry?: Fields;
  diff: TurnDiffPayload;
  decide: (fields?: Fields) => void;
};
const publications = new WeakMap<object, Promise<string>>();

// Both explicit entry points require confirmation of the server-provided
// diff and destination. Never infer approval from a chat message.
export async function reviewPairedDraft(
  host: Pick<CloudHost, "client" | "workspaceId">, ticket: object, sessionId: string, turn: string, initialTitle: string,
  present: (review?: DraftReview) => void, active: () => boolean, signal: AbortSignal,
  workspace?: WorkspaceTarget,
) {
  const { client, workspaceId } = host;
  const existing = publications.get(ticket);
  if (existing) return existing;
  if (workspace && (!workspaceId || !client.publishHostedWorkspaceDraft))
    return "Workspace draft publication is unavailable. Your changes are still saved.";
  const turnId = TurnIdSchema.parse(turn);
  if (workspace) {
    // The summary can still be refreshing, or another client may have published.
    const summary = await client.getSessionPullRequests(sessionId, signal);
    if (summary.sessionId !== sessionId || summary.status !== "available")
      return "Couldn’t check for an existing pull request. Refresh the summary before trying again.";
    const published = summary.pullRequests.find(pr => pr.publishedTurnId === turnId);
    if (published) return "[PR #" + published.number + "](" + published.url + ")";
  }
  const { diff } = await client.getTurnDiff({ turnId });
  if (!diff?.files.length || !diff.patch || diff.turnId !== turnId ||
    diff.startSnapshot.phase !== "start" || diff.terminalSnapshot.phase !== "terminal")
    return "No saved patch available for review.";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(diff)));
  const artifactSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const target = await client.getHostedSavedCommitTarget?.({
    sessionId, turnId, artifactSha256, ...(workspace && workspaceId ? { draftWorkspaceId: workspaceId } : {}),
  });
  if (target?.state === "unavailable" && target.reason === "github_access")
    return "GitHub repository access is required to publish. Your changes are saved. Check Settings → Git & worktrees → Restore access.";
  if (!target || target.state === "unavailable" || target.turnId !== turnId || target.sessionId !== sessionId ||
      target.artifactSha256 !== artifactSha256 || !target.publicationBase)
    return "Couldn’t verify the original Cloud branch and repository access. Your changes are still saved.";
  const base = target.publicationBase;
  if (workspace) {
    if (target.state !== "workspace" || target.draftWorkspaceId !== workspaceId ||
        base.owner + "/" + base.repository !== workspace.fullName ||
        (workspace.branch !== undefined && workspace.branch !== base.branch))
      return "The saved changes belong to a different Cloud destination.";
  } else if (target.state !== "available" || !target.commitAvailable ||
      !client.commitHostedSavedArtifact || !client.publishHostedSavedArtifact) {
    return "The Cloud checkout has no available publication target.";
  }
  if (diff.startSnapshot.headSha !== base.sha || diff.terminalSnapshot.headSha !== base.sha)
    return "The original Cloud base could not be verified.";
  if (!active()) throw new Error("Chat changed");
  const ask = (retry?: Fields) => new Promise<Fields | undefined>(resolve => {
    if (signal.aborted || !active()) return resolve(undefined);
    const cancel = () => resolve(undefined);
    signal.addEventListener("abort", cancel, { once: true });
    present({ workspace: !!workspace, repository: base.owner + "/" + base.repository, branch: base.branch, sha: base.sha,
      diff, title: initialTitle, retry, decide: value => {
        signal.removeEventListener("abort", cancel);
        resolve(value);
      } });
  });
  const fields = await ask();
  if (!active()) throw new Error("Chat changed");
  present(undefined);
  if (!fields) return "Draft declined.";
  const pending = publications.get(ticket);
  if (pending) return pending;
  const { title, body, ...author } = fields;
  const input = { sessionId, turnId, artifactSha256, message: title, ...author };
  const draft = { title, body };
  const task = (async () => {
    let result;
    if (workspace) {
      let confirmed: Fields | undefined = fields;
      while (confirmed && active() && !signal.aborted) {
        const { title: confirmedTitle, body: description, ...identity } = confirmed;
        result = await client.publishHostedWorkspaceDraft?.({
          sessionId, turnId, artifactSha256, message: confirmedTitle, ...identity,
          base, draft: { title: confirmedTitle, body: description }, authority: "workspace",
        });
        // Only an explicit refusal before the ref write is safe to offer again.
        if (result?.state !== "unavailable") break;
        confirmed = await ask(confirmed);
        if (!active() || signal.aborted) return "Draft review cancelled.";
        present(undefined);
        if (!confirmed) return "Draft unavailable. The Cloud patch is saved.";
      }
    } else {
      if (target?.state !== "available") return "Original checkout unavailable.";
      const native = { ...input, artifactId: target.artifactId };
      const saved = await client.commitHostedSavedArtifact?.(native);
      if (saved?.state !== "committed" || saved.branch !== target.branch)
        return "Cloud commit unconfirmed. Check saved changes before retrying.";
      if (!active()) return "Committed. Publication cancelled after the chat changed.";
      result = await client.publishHostedSavedArtifact?.({
        ...native, action: "publish", commitSha: saved.commitSha, base, draft,
      });
      if (result?.state === "published" && result.commitSha !== saved.commitSha)
        return "The draft does not match the saved commit.";
    }
    if (result?.state === "published" &&
        result.pullRequestUrl === "https://github.com/" + base.owner + "/" + base.repository + "/pull/" + result.pullRequestNumber)
      return "[Draft PR #" + result.pullRequestNumber + "](" + result.pullRequestUrl + ")" +
        (result.baseChanged ? " · Base changed. Review before merging." : "");
    if (result?.state === "pushed")
      return "GitHub accepted branch `" + result.branch + "`, but I could not confirm a draft PR. Check the repository’s pull requests for that branch before creating another.";
    return "Draft publication unconfirmed. Check the repository’s branches and open pull requests before retrying.";
  })().catch((error: unknown) => {
    if (error instanceof AppServerClientError && error.cause instanceof AppServerTransportError &&
        error.cause.code === "timeout")
      return "GitHub publication timed out. Check the repository’s branches and pull requests before retrying.";
    const reason = error instanceof AppServerClientError
      ? error.serverError?.code ?? error.code
      : error instanceof Error && error.name === "ZodError" ? "invalid_request" : "unknown";
    if (reason === "invalid_request") return "Invalid draft request. Check the title, author, email and description.";
    return "Cloud publication unconfirmed (" + reason + "). Check the saved commit and GitHub before retrying.";
  });
  publications.set(ticket, task);
  return task;
}
