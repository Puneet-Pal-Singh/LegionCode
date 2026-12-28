import { AppServerClientError, AppServerTransportError } from "@legioncode/sdk";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../actionStyles.js";
import { TurnIdSchema, type TurnDiffPayload } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";

export type WorkspaceTarget = { fullName: string; branch?: string };
type Fields = { authorName: string; authorEmail: string; body: string };
export type DraftReview = {
  destination: string;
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
  host: Pick<CloudHost, "client" | "workspaceId">, ticket: object, sessionId: string, turn: string, title: string,
  present: (review?: DraftReview) => void, active: () => boolean, signal: AbortSignal,
  workspace?: WorkspaceTarget,
) {
  const { client, workspaceId } = host;
  const existing = publications.get(ticket);
  if (existing) return existing;
  if (workspace && (!workspaceId || !client.publishHostedWorkspaceDraft))
    return "Workspace draft publication is unavailable. Your changes are still saved.";
  const turnId = TurnIdSchema.parse(turn);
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
    return "GitHub repository access is required to publish. Your changes are saved. Check Settings → Git & worktrees → Choose repository.";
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
    present({ workspace: !!workspace, destination: base.owner + "/" + base.repository + " · " + base.branch + " @ " + base.sha.slice(0, 12),
      diff, title, retry, decide: value => {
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
  const { body, ...author } = fields;
  const input = { sessionId, turnId, artifactSha256, message: title, ...author };
  const draft = { title, body };
  const task = (async () => {
    let result;
    if (workspace) {
      let confirmed: Fields | undefined = fields;
      while (confirmed && active() && !signal.aborted) {
        const { body: description, ...identity } = confirmed;
        result = await client.publishHostedWorkspaceDraft?.({
          sessionId, turnId, artifactSha256, message: title, ...identity,
          base, draft: { title, body: description }, authority: "workspace",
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

export function PairedDraft({ review, onConfirm }: { review: DraftReview; onConfirm?: () => void }) {
  return <form className="space-y-2 rounded-xl border border-zinc-500/30 p-3 text-sm" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    if (!field("name") || !field("email")) return;
    onConfirm?.();
    review.decide({ authorName: field("name"), authorEmail: field("email"), body: field("body") });
  }}>
    <strong>{review.title}</strong>
    <p className="text-zinc-400">{review.destination}</p>
    {review.workspace && <p>Use your connected GitHub account to publish the reviewed text edits on a new branch.</p>}
    {review.retry && <p role="alert">No branch was published. Check repository access and the original base before trying again.</p>}
    {review.diff.files.map(file => <div key={file.path} className="break-all">{file.path}</div>)}
    <pre className="max-h-60 overflow-auto text-xs">{review.diff.patch}</pre>
    <input className="w-full rounded-lg border border-white/10 bg-transparent px-3 py-2" name="name" defaultValue={review.retry?.authorName} required maxLength={100} placeholder="Commit author" aria-label="Commit author"/>
    <input className="w-full rounded-lg border border-white/10 bg-transparent px-3 py-2" name="email" defaultValue={review.retry?.authorEmail} type="email" required maxLength={200} placeholder="Commit email" aria-label="Commit email"/>
    <textarea className="w-full rounded-lg border border-white/10 bg-transparent px-3 py-2" name="body" defaultValue={review.retry?.body} maxLength={8192} placeholder="Draft description" aria-label="Draft description"/>
    <div className="flex justify-end gap-3">
      <button type="button" className={SECONDARY_BUTTON} onClick={() => review.decide()}>Skip</button>
      <button className={PRIMARY_BUTTON} type="submit">Commit, push &amp; open draft PR</button>
    </div>
  </form>;
}
