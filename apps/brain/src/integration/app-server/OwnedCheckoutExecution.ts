import { snapshotExecutionDomain, executionDomainDigest } from "@repo/worker-protocol/private/execution-domain";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { RunAttemptIdSchema, RunIdSchema, userIdFromExternalId, workspaceIdFromExternalId, type TaskCheckout } from "@repo/platform-protocol";
import { PostgresTaskWorkspaceRepository, type TaskCheckoutIssuanceRepository } from "@repo/persistence";
import { resolveExecutionScope } from "../../controllers/chat-runtime-helpers";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { withBrainPersistenceRepository } from "../../services/persistence/BrainPersistenceRepositoryFactory";
import { SecureExecutionSessionClient, validateNativeOriginalSessionReference, type SecureExecutionSessionHandle } from "../../services/secure-execution/SecureExecutionSessionClient";
import { SecureTaskCheckoutRootCapability } from "../../runtime/task-workspaces/TaskCheckoutExecutionOrchestrator";
import { readCloudCheckoutPin } from "../../runtime/task-workspaces/CloudCheckout";
import { nativeCheckoutBootstrapIntent } from "../../runtime/task-workspaces/NativeCheckoutBootstrap";
import { toSecureExecutionWorkspaceScope, type SecureExecutionWorkspaceScope } from "../../runtime/RuntimeWorkspaceScope";
import type { Env } from "../../types/ai";

export interface OwnedCheckoutExecution {
  readonly startTree: string;
  readonly runId: string;
  readonly brainSessionId: string;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
  readonly session: SecureExecutionSessionHandle;
  readonly liveCheckout?: { id: string; owner: string };
  readonly nativeGitIdentity?: Awaited<ReturnType<SecureExecutionSessionClient["borrowQualifiedNativeGitOriginal"]>>["identity"];
  readonly publishSavedArtifact?: (
    plan: Parameters<SecureExecutionSessionClient["publishNativeCheckoutArtifact"]>[1],
  ) => ReturnType<SecureExecutionSessionClient["publishNativeCheckoutArtifact"]>;
}

type SettledCheckout = Extract<TaskCheckout, { status: "settled" }>;
type OwnedCheckoutSelection = {
  runId: string;
  sessionId?: string;
  turnId?: string;
  runAttemptId?: string;
  savedPublicationCheckout?: SettledCheckout;
};
export type OwnedSavedArtifactLookup = {
  readonly lookupSavedArtifactResult: (
    plan: Parameters<SecureExecutionSessionClient["lookupNativeCheckoutArtifact"]>[0],
  ) => ReturnType<SecureExecutionSessionClient["lookupNativeCheckoutArtifact"]>;
  readonly readReviewedPack: SecureExecutionSessionClient["readNativeCheckoutReviewedPack"];
  readonly recoverSavedArtifactResult: SecureExecutionSessionClient["lookupRetainedNativeCheckoutArtifact"];
  readonly readRecoveredReviewedPack: SecureExecutionSessionClient["readRetainedNativeCheckoutReviewedPack"];
};

export function resolveOwnedCheckoutExecution(
  request: Request,
  env: Env,
  userId: string,
  params: OwnedCheckoutSelection & { savedPublicationCheckout: SettledCheckout },
  lookupOnly: true,
): Promise<OwnedSavedArtifactLookup>;
/** Authorize and borrow the exact original checkout; never create, renew or recover it. */
export function resolveOwnedCheckoutExecution(
  request: Request,
  env: Env,
  userId: string,
  params: OwnedCheckoutSelection,
): Promise<OwnedCheckoutExecution>;
export async function resolveOwnedCheckoutExecution(
  request: Request,
  env: Env,
  userId: string,
  params: OwnedCheckoutSelection,
  lookupOnly?: true,
): Promise<OwnedCheckoutExecution | OwnedSavedArtifactLookup> {
  // Request-owned strings must not change while authorization/persistence yield.
  const { runId: requestedRunId, sessionId: requestedSessionId, turnId: requestedTurnId,
    runAttemptId: requestedRunAttemptId, savedPublicationCheckout } = params;
  if (lookupOnly && !savedPublicationCheckout)
    throw checkoutUnavailable("An exact settled saved artifact is required.");
  const correlationId = request.headers.get("X-Correlation-Id") ?? crypto.randomUUID();
  const scope = await resolveExecutionScope(request, env, requestedRunId, correlationId);
  if (scope.userId !== userId) throw checkoutNotFound("Run not found");

  const run = await withRunRepository(env, (repository) => repository.getRun(requestedRunId, userId));
  if (!run || run.id !== requestedRunId || (requestedSessionId !== undefined && requestedSessionId !== run.sessionId)) {
    throw checkoutNotFound("Run not found for owned conversation");
  }
  if (!run.workspaceId || run.workspaceId !== scope.workspaceId) {
    throw checkoutNotFound("Run workspace not found");
  }

  const admission = await withTurnAdmissionRepository(env, (repository) =>
    requestedTurnId ? repository.getByTurnId(requestedTurnId) : repository.getBySessionAndRunId(run.sessionId, run.id),
  );
  if (
    !admission || admission.userId !== userId || admission.runId !== run.id || admission.sessionId !== run.sessionId ||
    (requestedTurnId !== undefined && admission.turnId !== requestedTurnId) ||
    (requestedRunAttemptId !== undefined && admission.runAttemptId !== requestedRunAttemptId) ||
    admission.workspaceId !== scope.workspaceId || admission.state !== "admitted"
  ) {
    throw checkoutNotFound("No owned turn checkout exists for this run");
  }

  const runAttemptId = RunAttemptIdSchema.parse(admission.runAttemptId);
  const checkout = await withBrainPersistenceRepository(
    env,
    env.AUTH_TASK_WORKSPACE_REPOSITORY,
    (client) => new PostgresTaskWorkspaceRepository(client),
    (repository) => repository.getByRunAttemptId(runAttemptId),
  );
  const expectedWorkspaceId = workspaceIdFromExternalId(scope.workspaceId);
  if (
    !checkout ||
    (checkout.status === "active" && run.status !== "running") ||
    (checkout.status === "settled" && ((!lookupOnly && run.status !== "completed") || !checkout.settledAt)) ||
    (checkout.status !== "active" && checkout.status !== "settled") ||
    checkout.workspaceId !== expectedWorkspaceId ||
    checkout.threadId !== admission.threadId ||
    checkout.turnId !== admission.turnId ||
    checkout.runAttemptId !== runAttemptId
  ) {
    throw checkoutUnavailable("The original task checkout is unavailable for checkout access.");
  }
  if (lookupOnly && (checkout.status !== "settled" || admission.executionState !== "settled"))
    throw checkoutUnavailable("The original saved turn is not settled.");
  if (savedPublicationCheckout &&
      JSON.stringify(checkout) !== JSON.stringify(savedPublicationCheckout))
    throw checkoutUnavailable("The verified saved artifact no longer belongs to the original settled checkout.");

  new SecureTaskCheckoutRootCapability().assertCheckoutRootSupported(checkout, correlationId);
  const runId = RunIdSchema.parse(run.id);
  const workspaceScope = toSecureExecutionWorkspaceScope({
    runId,
    threadId: checkout.threadId,
    turnId: checkout.turnId,
    runAttemptId: checkout.runAttemptId,
    workspaceId: checkout.workspaceId,
    root: checkout.filesystemRoot,
  });
  try {
    const domainState = await withBrainPersistenceRepository(
      env,
      env.AUTH_TASK_WORKSPACE_REPOSITORY,
      (client) => new PostgresTaskWorkspaceRepository(client),
      async (repository) => {
        const custody = repository as typeof repository &
          Partial<TaskCheckoutIssuanceRepository>;
        if (!custody.getCheckoutExecutionDomainState)
          throw checkoutUnavailable(
            "The original checkout execution binding is unavailable.",
          );
        return await custody.getCheckoutExecutionDomainState(checkout.checkoutId);
      },
    );
    if (domainState.kind !== "legacy" && domainState.kind !== "marked") throw checkoutUnavailable(
      "The original checkout execution binding is unavailable.",
    );
    if (domainState.kind === "marked" && !domainState.domain) throw checkoutUnavailable(
      "The original checkout execution binding is unavailable.",
    );
    const persistedDomain = domainState.kind === "marked" ? domainState.domain : undefined;
    const executionDomain = persistedDomain ? snapshotExecutionDomain(persistedDomain.value) : undefined;
    if (executionDomain) {
      const domainScope = executionDomain.scope;
      if ((await executionDomainDigest(executionDomain)) !== persistedDomain?.digest ||
        domainScope.userId !== userId || domainScope.brainSessionId !== run.sessionId || domainScope.runId !== run.id ||
        domainScope.workspaceId !== expectedWorkspaceId || domainScope.threadId !== admission.threadId ||
        domainScope.turnId !== admission.turnId || domainScope.runAttemptId !== admission.runAttemptId) {
        throw checkoutUnavailable("The original checkout execution binding is unavailable.");
      }
    }
    const expectedOriginal = { secureSessionId: checkout.secureSessionId, leaseId: checkout.leaseId,
      sandboxId: checkout.sandboxId, generation: checkout.generation };
    if (executionDomain?.domain === "legioncode_native") {
      if (!persistedDomain) throw checkoutUnavailable("The original checkout execution binding is unavailable.");
      const pin = lookupOnly ? undefined : await readCloudCheckoutPin(env, userId, run.sessionId);
      const { originalReference, intent } = await withBrainPersistenceRepository(
        env,
        env.AUTH_TASK_WORKSPACE_REPOSITORY,
        (client) => new PostgresTaskWorkspaceRepository(client),
        async (repository) => {
          const custody = repository as typeof repository & Partial<TaskCheckoutIssuanceRepository>;
          if (!custody.getCheckoutOriginalReference) throw checkoutUnavailable(
            "The original checkout execution binding is unavailable.",
          );
          const originalReference = validateNativeOriginalSessionReference(
            await custody.getCheckoutOriginalReference(checkout.checkoutId),
            { ...expectedOriginal, executionDomainDigest: persistedDomain.digest },
          );
          const snapshot = await repository.getBySnapshotId(checkout.snapshotId);
          if (!snapshot || snapshot.snapshotId !== checkout.snapshotId ||
              snapshot.workspaceId !== checkout.workspaceId || snapshot.authorizedTreeId !== checkout.startTreeId ||
              snapshot.repository.provider !== "github" ||
              snapshot.provenance.kind !== "authorized_repository" ||
              snapshot.provenance.authorizedByUserId !== userIdFromExternalId(userId))
            throw checkoutUnavailable("The original checkout snapshot is unavailable.");
          const intent = nativeCheckoutBootstrapIntent(snapshot, checkout.checkoutId, checkout.filesystemRoot, pin?.snapshot);
          if (intent.workingBranch !== checkout.workingBranch)
            throw checkoutUnavailable("The original checkout branch is unavailable.");
          return { originalReference, intent };
        },
      );
      const sessionClient = new SecureExecutionSessionClient(
        env, run.sessionId, runId, workspaceScope, originalReference, executionDomain,
      );
      if (lookupOnly) {
        const lookupSavedArtifactResult: OwnedSavedArtifactLookup["lookupSavedArtifactResult"] =
          (plan) => sessionClient.lookupNativeCheckoutArtifact(plan, intent.workingBranch);
        const recoverSavedArtifactResult: OwnedSavedArtifactLookup["recoverSavedArtifactResult"] =
          async (selector, signal) => selector.workingBranch === intent.workingBranch
            ? sessionClient.lookupRetainedNativeCheckoutArtifact(selector, signal) : { state: "unavailable" };
        return {
          lookupSavedArtifactResult,
          recoverSavedArtifactResult,
          readReviewedPack: async (plan, commitSha, signal) => {
            signal.throwIfAborted();
            const original = await lookupSavedArtifactResult(plan);
            if (original.state !== "settled" || original.receipt.outcome !== "committed" ||
                original.receipt.candidateSha !== commitSha)
              throw checkoutUnavailable("The exact saved commit is unavailable for publication.");
            return await sessionClient.readNativeCheckoutReviewedPack(plan, commitSha, signal);
          },
          readRecoveredReviewedPack: async (selector, operation, signal) => {
            if (selector.workingBranch !== intent.workingBranch)
              throw checkoutUnavailable("The exact saved commit is unavailable for publication.");
            return await sessionClient.readRetainedNativeCheckoutReviewedPack(selector, operation, signal);
          },
        };
      }
      const original = await sessionClient.borrowQualifiedNativeGitOriginal(intent);
      const publishSavedArtifact: OwnedCheckoutExecution["publishSavedArtifact"] = savedPublicationCheckout
        ? (plan) => sessionClient.publishNativeCheckoutArtifact(original, plan)
        : undefined;
      return { startTree: checkout.startTreeId, runId, brainSessionId: run.sessionId, workspaceScope, session: original.session,
        nativeGitIdentity: original.identity, ...(publishSavedArtifact ? { publishSavedArtifact } : {}) };
    }
    if (savedPublicationCheckout) throw checkoutUnavailable("A qualified Native saved checkout is required.");
    const sessionClient = new SecureExecutionSessionClient(
      env,
      run.sessionId,
      run.id,
      workspaceScope,
      { ...expectedOriginal, ...(persistedDomain ? { executionDomainDigest: persistedDomain.digest } : {}) },
      executionDomain,
    );
    const session = await sessionClient.borrowOriginal();
    const live = checkout.status === "active" && domainState.kind === "legacy" &&
      env.NATIVE_CHECKOUT_MODE === undefined && !!env.INTERNAL_RUNTIME_EVENT_SECRET?.trim() &&
      session.lease.executionDomainDigest === undefined && !session.nativeSandboxBinding &&
      "mutationMode" in session.lease && session.lease.mutationMode === "serialized" &&
      "owner" in session.lease && session.lease.owner === session.sessionId && session.expiresAt > Date.now();
    return {
      ...(live ? { liveCheckout: { id: checkout.checkoutId, owner: userId } } : {}),
      startTree: checkout.startTreeId,
      runId,
      brainSessionId: run.sessionId,
      workspaceScope,
      session,
    };
  } catch {
    throw checkoutUnavailable("The original task checkout is unavailable for checkout access.");
  }
}

function checkoutNotFound(message: string): AppServerOperationError {
  return new AppServerOperationError(404, "not_found", message, "CHECKOUT_NOT_FOUND", false);
}
function checkoutUnavailable(message: string): AppServerOperationError {
  return new AppServerOperationError(503, "server_unavailable", message, "CHECKOUT_UNAVAILABLE", false);
}
