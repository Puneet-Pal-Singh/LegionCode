import {
  AppServerOperationError,
  type AppServerComposition,
} from "@legioncode/app-server/server";
import type { HostedSavedCommitRequest, HostedSavedCommitResult, HostedSavedCommitTarget, HostedSavedCommitTargetRequest } from "@legioncode/app-server/protocol";
import { runIdFromTurnId } from "@repo/platform-protocol";
import { isDomainError, mapDomainErrorToHttp } from "../../domain/errors";
import { getAuthenticatedUserSession } from "../../services/AuthService";
import { readVerifiedHostedPublicationArtifact } from "../../services/edit-artifacts/HostedTurnDiffReader";
import { resolveCommitIdentityForCommit } from "../../services/git/GitCommitIdentityService";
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
  userId: string,
): HostedGitOperationsService & { savedCommit: HostedSavedCommitService } {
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
      commit: async (input) => projectSavedCommitReceipt(await commitApprovedSavedArtifact(input)),
      lookup: async (input) => {
        const result = await lookupApprovedSavedArtifactCommit(input);
        return result.state === "settled" ? projectSavedCommitReceipt(result.receipt) : result;
      },
    },
  };

  async function readSavedCommitTarget(input: HostedSavedCommitTargetRequest): Promise<HostedSavedCommitTarget> {
    const actor = await requireSavedCommitActor();
    try {
      const { saved, selection } = await readSavedCommit(actor.userId, input, true);
      await resolveOwnedCheckoutExecution(request, env, actor.userId, selection, true);
      let commitAvailable = false;
      try {
        const execution = await resolveOwnedCheckoutExecution(request, env, actor.userId, selection);
        commitAvailable = Boolean(execution.publishSavedArtifact &&
          execution.nativeGitIdentity?.branch === saved.checkout.workingBranch &&
          execution.nativeGitIdentity.tipSha === saved.expectedOld);
      } catch { /* A retained artifact can still be checked after its original lease ends. */ }
      return { ...input, state: "available", artifactId: saved.artifactId, branch: saved.checkout.workingBranch, commitAvailable };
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
    if (!authorName || !authorEmail)
      throw new AppServerOperationError(409, "conflict", "Confirm the commit author.",
        "COMMIT_IDENTITY_REQUIRED", false);
    const author = await resolveCommitIdentityForCommit(env, actor, { authorName, authorEmail });
    if (!author || author.authorName !== authorName || author.authorEmail !== authorEmail)
      throw new AppServerOperationError(409, "conflict", "Confirm the exact commit author name and email.",
        "COMMIT_IDENTITY_REQUIRED", false);
    return {
      actorUserId: actor.userId,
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
      appServerCategory(error.status),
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
