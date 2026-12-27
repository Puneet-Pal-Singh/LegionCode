import { GitHubAPIError } from "@legioncode/github-bridge";
import type { HostedSavedPublicationResult, HostedWorkspaceDraftRequest } from "@legioncode/app-server/protocol";
import { readCloudCheckoutPin } from "../../runtime/task-workspaces/CloudCheckout";
import type { Env } from "../../types/ai";
import { type getAuthenticatedUserSession, getGitHubClient } from "../AuthService";
import { readVerifiedHostedPublicationArtifact } from "../edit-artifacts/HostedTurnDiffReader";
import { readOriginalGitHubPublicationSource } from "../github/DesktopGitHubPublicationReads";
import { reserveHostedReviewedPublication, rememberHostedReviewedPullRequest } from "../github/HostedReviewedPublicationReceipts";
import { hostedReviewedPublicationOperationId } from "../github/PublishHostedReviewedCommit";
import { BrainLifecycleEventStore } from "../lifecycle/BrainLifecycleEventStore";
import { resolveSecureCloudAuthority } from "../secure-execution/SecureExecutionSessionClient";
import { resolveCommitIdentityForCommit } from "./GitCommitIdentityService";
import { reviewedWorkspaceFiles } from "./ReviewedWorkspacePatch";

// This is a user-approved GitHub operation on an immutable workspace diff.
// No sandbox receives a credential, and no signed checkout can use this route.
export async function publishWorkspaceDraft(request: Request, env: Env,
  actor: NonNullable<Awaited<ReturnType<typeof getAuthenticatedUserSession>>>,
  input: HostedWorkspaceDraftRequest): Promise<HostedSavedPublicationResult> {
  const { sessionId, turnId, artifactSha256, base, draft } = input;
  const unavailable = { state: "unavailable" } as const;
  const reject = () => { throw new Error("Workspace draft unavailable"); };
  let stage: "push" | "pull_request" | undefined;
  let pushed: Extract<HostedSavedPublicationResult, { state: "pushed" }> | undefined;
  // Bind the reviewed operation to the controller's authenticated request.
  // Re-read and compare the live GitHub credential before any object write.
  const { userId } = actor;
  let step = "cloud_access";
  try {
    if (!actor.cloudAccess || env.ENVIRONMENT !== "development") return reject();
    step = "github_access";
    if (!actor.session.encryptedToken) return reject();
    step = "approval";
    if (input.message !== draft.title || input.authority !== "workspace") return reject();
    step = "checkout";
    const pin = await readCloudCheckoutPin(env, userId, sessionId);
    if (pin?.authority !== "workspace" || pin.branch !== base.branch || pin.commit !== base.sha ||
        await resolveSecureCloudAuthority(env) !== "workspace") return reject();
    step = "artifact";
    const saved = await readVerifiedHostedPublicationArtifact(env, new BrainLifecycleEventStore(env),
      userId, turnId, { sessionId, artifactSha256 });
    const source = saved.publicationSource;
    if (!source || source.baseBranch !== base.branch || source.baseSha !== base.sha ||
        source.owner !== base.owner.toLowerCase() || source.name !== base.repository.toLowerCase() ||
        saved.startTree !== pin.tree || saved.expectedOld !== base.sha) return reject();
    step = "repository";
    const approved = await readOriginalGitHubPublicationSource(source, request, actor.session, env);
    const { owner, name, repositoryId, accountId } = approved;
    step = "destination";
    if (String(repositoryId) !== pin.repositoryId || owner !== base.owner || name !== base.repository)
      return reject();
    step = "author";
    const author = await resolveCommitIdentityForCommit(env, actor, input);
    if (!author || author.authorEmail !== input.authorEmail || author.authorName !== input.authorName) return reject();
    step = "session";
    const auth = await getGitHubClient(request, env);
    // Session reads deserialize separate objects, even for an unchanged credential.
    const original = actor.session.encryptedToken;
    const current = auth?.session.encryptedToken;
    if (!auth || auth.userId !== userId || !current || current.ciphertext !== original.ciphertext ||
        current.iv !== original.iv || current.tag !== original.tag) return reject();
    const { client } = auth;
    step = "patch";
    const files = await reviewedWorkspaceFiles(client, owner, name, base.sha, saved.diff);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]);
    step = "tree";
    const commitSha = await client.createReviewedCommit(repositoryId, { sha: base.sha, tree: saved.startTree },
      saved.terminalTree, files, { name: author.authorName, email: author.authorEmail,
        date: saved.diff.terminalSnapshot.capturedAt }, input.message, signal);
    const publication = { target: { owner, name, repositoryId, accountId }, commitSha,
      artifactId: saved.artifactId, artifactSha256, base: { branch: base.branch, sha: base.sha } };
    const operationId = hostedReviewedPublicationOperationId({ ...publication, userId });
    const branch = "legioncode/" + operationId.slice(0, 32);
    const locator = { ...publication, operationId };
    const scope = { userId, sessionId, turnId, threadId: saved.checkout.threadId,
      workspaceId: saved.admittedWorkspaceId, runAttemptId: saved.checkout.runAttemptId };
    step = "reservation";
    if (!(await reserveHostedReviewedPublication(env, scope, locator))) return reject();
    const recheck = async () => {
      const current = await readOriginalGitHubPublicationSource(source, request, actor.session, env, { signal });
      if (current.accountId !== accountId || current.repositoryId !== repositoryId) throw new Error("GitHub target changed");
      signal.throwIfAborted();
    };
    await recheck();
    // Create only. Never update an existing ref or retry a write with an unknown result.
    stage = "push";
    await client.createBranch(owner, name, branch, commitSha);
    pushed = { state: "pushed", branch, commitSha, canCreateDraft: false };
    stage = "pull_request";
    await recheck();
    const pr = await client.createPullRequest(owner, name, { ...draft, base: base.branch, head: branch, draft: true }, commitSha);
    if (pr.state !== "open" || pr.title !== draft.title || (pr.body ?? "") !== draft.body ||
        pr.base.repo?.id !== repositoryId || !Number.isSafeInteger(pr.number) || pr.number < 1 ||
        pr.html_url !== "https://github.com/" + owner + "/" + name + "/pull/" + pr.number)
      return pushed;
    if (!(await rememberHostedReviewedPullRequest(env, scope, locator, pr.number).catch(() => false)))
      console.warn("[workspace-draft] verified receipt storage unavailable");
    return { state: "published", commitSha, branch, pullRequestNumber: pr.number,
      pullRequestUrl: pr.html_url, baseChanged: pr.base.sha !== base.sha };
  } catch (error) {
    // GitHub error messages can contain repository data. Only log the failure category.
    const reason = error instanceof GitHubAPIError ? "github_" + error.status :
      error instanceof Error && error.name === "TimeoutError" ? "timeout" :
      error instanceof Error && error.name === "AbortError" ? "aborted" :
      error instanceof TypeError ? "transport" : "verification";
    console.warn("[workspace-draft] unconfirmed", stage ?? step, reason);
    return pushed ?? (stage ? { state: "indeterminate", stage } : unavailable);
  }
}
