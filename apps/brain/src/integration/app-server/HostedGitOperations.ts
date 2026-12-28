import { publishWorkspaceDraft, readWorkspaceDraftTarget } from "../../services/git/PublishWorkspaceDraft";
import {
  AppServerOperationError,
  type AppServerComposition,
} from "@legioncode/app-server/server";
import type {
  HostedRecoveredSavedPublicationRequest, HostedSavedCommitRecoveryRequest, HostedSavedCommitRecoveryResult,
  HostedSavedCommitRequest, HostedSavedCommitResult, HostedSavedCommitTarget, HostedSavedCommitTargetRequest,
  HostedSavedPublicationRequest, HostedSavedPublicationResult,
} from "@legioncode/app-server/protocol";
import { runIdFromTurnId } from "@repo/platform-protocol";
import { isDomainError, mapDomainErrorToHttp } from "../../domain/errors";
import { getAuthenticatedUserSession, type UserSessionRecord } from "../../services/AuthService";
import { readVerifiedHostedPublicationArtifact } from "../../services/edit-artifacts/HostedTurnDiffReader";
import { readOriginalGitHubPublicationSource } from "../../services/github/DesktopGitHubPublicationReads";
import {
  hostedReviewedPublicationOperationId, publishHostedReviewedCommit,
} from "../../services/github/PublishHostedReviewedCommit";
import {
  rememberHostedReviewedPullRequest, reserveHostedReviewedPublication,
} from "../../services/github/HostedReviewedPublicationReceipts";
import { CommitIdentityError, resolveCommitIdentityForCommit } from "../../services/git/GitCommitIdentityService";
import { BrainLifecycleEventStore } from "../../services/lifecycle/BrainLifecycleEventStore";
import { resolveOwnedCheckoutExecution, type OwnedCheckoutExecution, type OwnedSavedArtifactLookup } from "./OwnedCheckoutExecution";
import {
  GitExecutionError,
  GitExecutionService,
} from "../../services/git/GitExecutionService";
import type { Env } from "../../types/ai";

type HostedGitOperationsService = NonNullable<AppServerComposition["hostedGitOperationsService"]>;
type HostedSavedCommitService = NonNullable<AppServerComposition["hostedSavedCommitService"]>;
type GitParams = Parameters<
  HostedGitOperationsService[keyof HostedGitOperationsService]
>[0];

export function composeHostedGitOperations(
  request: Request,
  env: Env,
  principal: NonNullable<Awaited<ReturnType<typeof getAuthenticatedUserSession>>>,
): HostedGitOperationsService & { savedCommit: HostedSavedCommitService } {
  const { userId } = principal;
  return {
    status: async (params) => await run("status", params, (operations) => operations.status(params)),
    diff: async (params) => await run("diff", params, (operations) => operations.diff(params)),
    stage: async (params) => await run("stage", params, (operations) => operations.stage(params)),
    commit: async (params) => await run("commit", params, (operations) => operations.commit(request, params)),
    branch: async (params) => await run("branch", params, (operations) => operations.branch(params)),
    push: async (params) => await run("push", params, (operations) => operations.push(request, params)),
    pullRequest: async (params) => await run("pullRequest", params, (operations) => operations.pullRequest(request, params)),
    savedCommit: {
      target: readSavedCommitTarget,
      publishWorkspaceDraft: input => publishWorkspaceDraft(request, env, principal, input),
      publish: publishApprovedSavedCommit,
      recover: recoverSavedCommit,
      publishRecovered: publishRecoveredSavedCommit,
      commit: async (input) => projectSavedCommitReceipt(await commitApprovedSavedArtifact(input)),
      lookup: async (input) => {
        const result = await lookupApprovedSavedArtifactCommit(input);
        return result.state === "settled" ? projectSavedCommitReceipt(result.receipt) : result;
      },
    },
  };

  async function readSavedCommitTarget(input: HostedSavedCommitTargetRequest): Promise<HostedSavedCommitTarget> {
    if (input.draftWorkspaceId) return readWorkspaceDraftTarget(request, env, principal, input);
    const actor = await requireSavedCommitActor();
    try {
      const { saved, selection } = await readSavedCommit(actor.userId, input, true);
      await resolveOwnedCheckoutExecution(request, env, actor.userId, selection, true);
      const publicationRead = saved.publicationSource
        ? readOriginalGitHubPublicationSource(saved.publicationSource, request, actor.session, env, { observeMovedBase: true })
          .catch(() => undefined)
        : undefined;
      let commitAvailable = false;
      try {
        const execution = await resolveOwnedCheckoutExecution(request, env, actor.userId, selection);
        commitAvailable = Boolean(execution.publishSavedArtifact &&
          execution.nativeGitIdentity?.branch === saved.checkout.workingBranch &&
          execution.nativeGitIdentity.tipSha === saved.expectedOld);
      } catch { /* A retained artifact can still be checked after its original lease ends. */ }
      const source = await publicationRead;
      return {
        ...input, state: "available", artifactId: saved.artifactId, branch: saved.checkout.workingBranch, commitAvailable,
        ...(source ? { publicationBase: {
          owner: source.owner, repository: source.name, branch: source.baseBranch, sha: source.baseSha,
        } } : {}),
      };
    } catch {
      return { state: "unavailable" };
    }
  }

  async function commitApprovedSavedArtifact(input: HostedSavedCommitRequest) {
    const { actorUserId, selection, plan } = await authorizeSavedCommit(input);
    const execution = await resolveOwnedCheckoutExecution(request, env, actorUserId, selection);
    if (!execution.publishSavedArtifact)
      throw new AppServerOperationError(409, "conflict", "The original Native checkout is unavailable.",
        "SAVED_COMMIT_ORIGINAL_UNAVAILABLE", false);
    return await execution.publishSavedArtifact(plan);
  }

  async function lookupApprovedSavedArtifactCommit(input: HostedSavedCommitRequest): ReturnType<OwnedSavedArtifactLookup["lookupSavedArtifactResult"]> {
    const { actorUserId, selection, plan } = await authorizeSavedCommit(input, true);
    try {
      const reader = await resolveOwnedCheckoutExecution(request, env, actorUserId, selection, true);
      return await reader.lookupSavedArtifactResult(plan);
    } catch (error) {
      if (error instanceof AppServerOperationError && error.operationCode === "CHECKOUT_UNAVAILABLE")
        return { state: "unavailable" };
      throw error;
    }
  }

  async function publishApprovedSavedCommit(input: HostedSavedPublicationRequest): Promise<HostedSavedPublicationResult> {
    try {
      const { actorUserId, session, saved, selection, plan } = await authorizeSavedCommit(input, true);
      const reader = await resolveOwnedCheckoutExecution(request, env, actorUserId, selection, true);
      const result = await reader.lookupSavedArtifactResult(plan);
      if (result.state !== "settled" || result.receipt.outcome !== "committed" || result.receipt.candidateSha !== input.commitSha)
        return { state: "unavailable" };
      return await publishVerifiedCommit(input, actorUserId, session, saved,
        (signal) => reader.readReviewedPack(plan, input.commitSha, signal), input.draft);
    } catch {
      return { state: "unavailable" };
    }
  }

  async function recoverSavedCommit(input: HostedSavedCommitRecoveryRequest): Promise<HostedSavedCommitRecoveryResult> {
    try {
      const original = await readRecoveredCommit(input);
      return original ? {
        state: "committed", commitSha: original.receipt.candidateSha, branch: original.receipt.identity.branch,
      } : { state: "unavailable" };
    } catch {
      return { state: "unavailable" };
    }
  }

  async function publishRecoveredSavedCommit(input: HostedRecoveredSavedPublicationRequest): Promise<HostedSavedPublicationResult> {
    try {
      const original = await readRecoveredCommit(input);
      if (!original || original.receipt.candidateSha !== input.commitSha) return { state: "unavailable" };
      const { actor, saved, selector, reader, receipt } = original;
      return await publishVerifiedCommit(input, actor.userId, actor.session, saved,
        (signal) => reader.readRecoveredReviewedPack(selector,
          { operationId: receipt.operationId, commitSha: receipt.candidateSha }, signal),
        input.action === "lookup" ? undefined : input.draft);
    } catch {
      return { state: "unavailable" };
    }
  }

  async function readRecoveredCommit(input: HostedSavedCommitRecoveryRequest) {
    const actor = await requireSavedCommitActor();
    const { saved, selection } = await readSavedCommit(actor.userId, input, true);
    const selector = {
      artifactId: saved.artifactId, artifactSha256: saved.artifactSha256,
      expectedOld: saved.expectedOld, terminalTree: saved.terminalTree, workingBranch: saved.checkout.workingBranch,
    };
    const reader = await resolveOwnedCheckoutExecution(request, env, actor.userId, selection, true);
    const result = await reader.recoverSavedArtifactResult(selector, request.signal);
    return result.state === "settled" && result.receipt.outcome === "committed"
      ? { actor, saved, reader, selector, receipt: result.receipt } : null;
  }

  async function publishVerifiedCommit(
    { base, commitSha, action, sessionId }: Pick<HostedSavedPublicationRequest, "base" | "commitSha" | "action" | "sessionId">,
    actorUserId: string,
    session: UserSessionRecord,
    saved: Awaited<ReturnType<typeof readVerifiedHostedPublicationArtifact>>,
    readReviewedPack: (signal: AbortSignal) => Promise<Uint8Array>,
    draft: HostedSavedPublicationRequest["draft"] | undefined,
  ): Promise<HostedSavedPublicationResult> {
    const source = saved.publicationSource;
    if (!source || base.sha !== saved.expectedOld || commitSha === base.sha || base.branch !== source.baseBranch)
      return { state: "unavailable" };
    const approved = await readOriginalGitHubPublicationSource(source, request, session, env, { observeMovedBase: true });
    if (approved.owner !== base.owner || approved.name !== base.repository || approved.baseSha !== base.sha)
      return { state: "unavailable" };
    const target = {
      owner: approved.owner, name: approved.name, accountId: approved.accountId, repositoryId: approved.repositoryId,
    };
    const publication = {
      target, commitSha, artifactId: saved.artifactId, artifactSha256: saved.artifactSha256,
      base: { branch: base.branch, sha: base.sha },
    };
    const locator = { ...publication, operationId: hostedReviewedPublicationOperationId({ ...publication, userId: actorUserId }) };
    const scope = {
      userId: actorUserId, sessionId, turnId: saved.checkout.turnId, threadId: saved.checkout.threadId,
      workspaceId: saved.admittedWorkspaceId, runAttemptId: saved.checkout.runAttemptId,
    };
    request.signal.throwIfAborted();
    if (action !== "lookup" && !await reserveHostedReviewedPublication(env, scope, locator))
      return { state: "unavailable" };
    return await publishHostedReviewedCommit({
      ...publication, env, request, session, userId: actorUserId, draft,
      baseIsCurrent: approved.observedBaseSha === base.sha,
      assertApprovedBase: async (signal) => {
        const current = await readOriginalGitHubPublicationSource(source, request, session, env, { signal });
        if (current.owner !== target.owner || current.name !== target.name || current.accountId !== target.accountId ||
            current.repositoryId !== target.repositoryId || current.baseBranch !== base.branch || current.baseSha !== base.sha)
          throw new Error("The original saved commit base is unavailable");
      },
      readReviewedPack,
      ...(action === "lookup" ? {} : {
        recordCreatedPullRequest: (number) => rememberHostedReviewedPullRequest(env, scope, locator, number),
      }),
    }, action);
  }

  async function requireSavedCommitActor() {
    const actor = await getAuthenticatedUserSession(request, env);
    if (!actor || actor.userId !== userId)
      throw new AppServerOperationError(401, "unauthorized", "Sign in to commit saved changes.",
        "SAVED_COMMIT_AUTHENTICATION_REQUIRED", false);
    return actor;
  }

  async function readSavedCommit(
    actorUserId: string,
    input: HostedSavedCommitTargetRequest & { artifactId?: string },
    lookupOnly?: true,
  ) {
    const { sessionId, turnId, artifactId, artifactSha256 } = input;
    const saved = await readVerifiedHostedPublicationArtifact(env, new BrainLifecycleEventStore(env), actorUserId,
      turnId, { sessionId, artifactId, artifactSha256, lookupOnly });
    return { saved, selection: {
      runId: runIdFromTurnId(turnId), sessionId, turnId, runAttemptId: saved.checkout.runAttemptId,
      savedPublicationCheckout: saved.checkout,
    } };
  }

  async function authorizeSavedCommit(input: HostedSavedCommitRequest, lookupOnly?: true) {
    const { message, authorName, authorEmail } = input;
    const actor = await requireSavedCommitActor();
    const { saved, selection } = await readSavedCommit(actor.userId, input, lookupOnly);
    if (!authorName || !authorEmail) throw savedCommitAuthorRequired();
    const author = await resolveCommitIdentityForCommit(env, actor, { authorName, authorEmail })
      .catch((error: unknown) => {
        if (error instanceof CommitIdentityError && error.code === "COMMIT_IDENTITY_INCOMPLETE")
          throw savedCommitAuthorRequired();
        throw error;
      });
    if (!author || author.authorName !== authorName || author.authorEmail !== authorEmail)
      throw savedCommitAuthorRequired();
    return {
      actorUserId: actor.userId,
      session: actor.session,
      saved,
      selection,
      plan: {
        version: 1 as const,
        artifactId: saved.artifactId,
        artifactSha256: saved.artifactSha256,
        startTree: saved.startTree,
        terminalTree: saved.terminalTree,
        expectedOld: saved.expectedOld,
        authorName: author.authorName,
        authorEmail: author.authorEmail,
        message,
      },
    };
  }

  async function run<T>(
    operation: string,
    params: GitParams,
    execute: (operations: GitExecutionService) => Promise<T>,
  ): Promise<T> {
    let execution: OwnedCheckoutExecution;
    try {
      execution = await resolveOwnedCheckoutExecution(request, env, userId, params);
    } catch (error) {
      throw mapOwnedGitError(error, operation);
    }
    try {
      return await execute(new GitExecutionService(env, execution));
    } catch (error) {
      throw mapOwnedGitError(error, operation);
    }
  }
}

function savedCommitAuthorRequired() {
  return new AppServerOperationError(409, "conflict", "Confirm the exact commit author name and email.",
    "COMMIT_IDENTITY_REQUIRED", false);
}

function projectSavedCommitReceipt(
  receipt: Awaited<ReturnType<NonNullable<OwnedCheckoutExecution["publishSavedArtifact"]>>>,
): HostedSavedCommitResult {
  return receipt.outcome === "committed"
    ? { state: "committed", commitSha: receipt.candidateSha, branch: receipt.identity.branch }
    : { state: "unchanged" };
}


function mapOwnedGitError(error: unknown, operation: string): AppServerOperationError {
  if (error instanceof AppServerOperationError) return error;
  if (error instanceof GitExecutionError) {
    return new AppServerOperationError(
      error.status,
      error.code === "GIT_SELECTION_TOO_LARGE" ? "invalid_request" : appServerCategory(error.status),
      error.message,
      error.code,
      error.retryable,
      undefined,
      error.metadata ? { ...error.metadata } : undefined,
    );
  }
  if (isDomainError(error)) {
    const mapped = mapDomainErrorToHttp(error);
    return new AppServerOperationError(
      mapped.status,
      appServerCategory(mapped.status),
      mapped.message,
      mapped.code,
      error.retryable,
      error.correlationId,
      mapped.metadata,
    );
  }
  return new AppServerOperationError(
    503,
    "server_unavailable",
    `Git ${operation} is temporarily unavailable`,
    "GIT_OPERATION_UNAVAILABLE",
    true,
  );
}

function appServerCategory(status: number): "invalid_request" | "unauthorized" | "not_found" | "conflict" | "server_unavailable" {
  if (status === 400) return "invalid_request";
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  return "server_unavailable";
}
