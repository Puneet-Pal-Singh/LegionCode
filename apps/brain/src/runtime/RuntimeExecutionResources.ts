import { resolveCommitIdentityForStoredOAuthSession } from "../services/git/GitCommitIdentityService";
import { reviewedGitClient } from "../services/git/ReviewedGitClient";
import { prepareCloudCheckout, type CloudCheckoutPhase } from "./task-workspaces/CloudCheckout";
import { snapshotExecutionDomain } from "@repo/worker-protocol/private/execution-domain";
import type {
  IAgent,
  RunEngineDependencies,
  RuntimeKernelNativeRunnerInput,
} from "@legioncode/execution-engine/runtime";
import {
  RunIdSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import type { Env } from "../types/ai";
import { parseNativeProviderBindingForAdmission } from "@repo/persistence";
import type { NativeProviderCredentialContext } from "../services/providers/NativeProviderCredentialResolver";
import { DomainError } from "../domain/errors";
import { withTranscriptRepository } from "../services/sessions/TranscriptPersistenceFactory";
import { SecureGitArtifactClient } from "../services/edit-artifacts/SecureGitArtifactClient";
import { createEditArtifactCoordinator } from "../services/edit-artifacts/EditArtifactCaptureService";
import { CanonicalRuntimeTurnArtifactPort } from "../services/edit-artifacts/CanonicalRuntimeTurnArtifactPort";
import { SecureRuntimeGitSnapshotPort, SecureNativeRuntimeGitSnapshotPort } from "../services/edit-artifacts/SecureRuntimeGitSnapshotPort";
import { BrainApprovalGrantReader } from "../services/lifecycle/BrainApprovalGrantReader";
import { ProductionHookOrchestrator } from "../services/hooks/ProductionHookOrchestrator";
import { buildRuntimeDependencies } from "./factories/ExecutionGatewayFactory";
import { WorkspaceBootstrapService } from "./services/WorkspaceBootstrapService";
import { z } from "zod";
import type { SecureExecutionWorkspaceScope } from "./RuntimeWorkspaceScope";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import { TaskCheckoutIssuer } from "./task-workspaces/TaskCheckoutIssuer";
import { TaskCheckoutExecutionOrchestrator } from "./task-workspaces/TaskCheckoutExecutionOrchestrator";
import { TaskCheckoutRunLifecycle } from "./task-workspaces/TaskCheckoutRunLifecycle";
import type { NativePreparationCleanupReceipt } from "./RetainedNativeAttempt";
import { assertSecureNativeCheckoutPreflight, SecureExecutionSessionClient } from "../services/secure-execution/SecureExecutionSessionClient";

function checkoutLeaseSchema(scope: SecureExecutionWorkspaceScope, owner: string) {
  return z.object({
    expiresAt: z.number().int().safe().positive(),
    owner: z.literal(owner),
    mutationMode: z.literal("serialized"),
    workspaceScope: z.object({
      runId: z.literal(scope.runId), workspaceId: z.literal(scope.workspaceId),
      threadId: z.literal(scope.threadId), turnId: z.literal(scope.turnId),
      runAttemptId: z.literal(scope.runAttemptId), root: z.literal(scope.root),
    }),
  });
}

interface RuntimeExecutionResources {
  readonly agent: IAgent | undefined;
  readonly runEngineDeps: RunEngineDependencies;
  readonly drainProviderRequests: () => Promise<void>;
  readonly workspace: RuntimeKernelNativeRunnerInput["workspace"];
  readonly artifacts?: ReturnType<typeof createEditArtifactCoordinator>;
  readonly checkoutLifecycle?: TaskCheckoutRunLifecycle;
  readonly checkoutId?: string;
  readonly cloudContext?: string;
  readonly hooks?: ProductionHookOrchestrator;
}

type PreparationPhase = "checkout-issue" | "checkout-claim" | "dependencies" | CloudCheckoutPhase | "artifacts";

/** Resource capability comes from the owned saved chat, never the mutable global repository. */
export async function prepareRuntimeExecutionResources(
  ctx: unknown,
  env: Env,
  payload: ExecuteRunPayload,
  nativeCredentials?: NativeProviderCredentialContext,
  failureCleanup?: (receipt: NativePreparationCleanupReceipt) => void,
  assertCanStartCheckout?: () => void,
  attemptSignal?: AbortSignal,
  onPhase?: (phase: PreparationPhase) => void,
): Promise<RuntimeExecutionResources> {
  let exposurePossible = false;
  try {
    return await prepareOwnedRuntimeResources(ctx, env, payload, nativeCredentials, {
      expose: () => { exposurePossible = true; }, closed: receipt => failureCleanup?.(receipt),
    }, assertCanStartCheckout, attemptSignal, onPhase);
  } catch (error) {
    if (!exposurePossible) failureCleanup?.({ kind: "no_exposure" });
    throw error;
  }
}

async function prepareOwnedRuntimeResources(
  ctx: unknown, env: Env, payload: ExecuteRunPayload,
  nativeCredentials: NativeProviderCredentialContext | undefined,
  ownership: { expose(): void; closed(receipt: NativePreparationCleanupReceipt): void },
  assertCanStartCheckout?: () => void,
  attemptSignal?: AbortSignal,
  onPhase?: (phase: PreparationPhase) => void,
): Promise<RuntimeExecutionResources> {
  const { identity, userId, workspaceId, sessionId, runId } = payload;
  if (!identity || !userId || !workspaceId)
    throw new DomainError(
      "RUN_SCOPE_MISMATCH",
      "Authenticated turn scope is required.",
      409,
      false,
      payload.correlationId,
    );
  if (workspaceIdFromExternalId(identity.workspaceId) !== workspaceIdFromExternalId(workspaceId)) {
    throw new DomainError("RUN_SCOPE_MISMATCH", "The turn workspace does not match its execution workspace.", 409, false, payload.correlationId);
  }
  if (!nativeCredentials) throw new Error("Native execution requires its claimed provider binding");
  const expectedScope = { userId, workspaceId, sessionId, runId,
    threadId: identity.threadId, turnId: identity.turnId, runAttemptId: identity.runAttemptId };
  // Validate the stored binding against the actual execution tuple, then ensure
  // its private context names that same tuple. Context echoes grant no authority.
  parseNativeProviderBindingForAdmission(nativeCredentials.binding, expectedScope);
  parseNativeProviderBindingForAdmission(nativeCredentials.binding, nativeCredentials.scope);
  const claimedExecutionScope = Object.freeze({ ...nativeCredentials.scope });
  const session = await withTranscriptRepository(
    env,
    (repository) => repository.findSessionScope(userId, { sessionId }),
  );
  if (
    !session || session.id !== sessionId || session.userId !== userId ||
    (session.workspaceId !== null && session.workspaceId !== workspaceId)
  ) {
    throw new DomainError(
      "RUN_SCOPE_MISMATCH",
      "The conversation does not belong to this execution scope.",
      409,
      false,
      payload.correlationId,
    );
  }
  const selected = payload.input.repositoryContext && Object.freeze({ ...payload.input.repositoryContext });
  if (session.repository === null) {
    if (selected || payload.resumeSnapshotRef)
      throw new DomainError(
        "RUN_SCOPE_MISMATCH",
        "A projectless conversation cannot acquire repository resources.",
        409,
        false,
        payload.correlationId,
      );
    return {
      ...buildRuntimeDependencies(ctx, env, payload, {
        strict: true,
        issuedTaskCheckout: null,
        nativeProviderCredentials: nativeCredentials,
      }),
      workspace: null,
    };
  }
  if (
    !selected?.owner ||
    !selected.repo ||
    `${selected.owner}/${selected.repo}`.toLowerCase() !==
      session.repository.toLowerCase()
  ) {
    throw new DomainError(
      "RUN_SCOPE_MISMATCH",
      "Select the repository belonging to this conversation.",
      409,
      false,
      payload.correlationId,
    );
  }
  const orchestrator = new TaskCheckoutExecutionOrchestrator(env);
  ownership.expose();
  // A deployment chooses its checkout authority before admission. A failed
  // signed preflight must never retry through the unmarked issuer.
  const native = env.NATIVE_CHECKOUT_MODE === "signed";
  if (env.NATIVE_CHECKOUT_MODE !== undefined && !native)
    throw new DomainError("INVALID_CHECKOUT_MODE", "Unknown checkout mode", 503, false, payload.correlationId);
  assertCanStartCheckout?.();
  onPhase?.("checkout-issue");
  const issuer = new TaskCheckoutIssuer(env);
  const issued = !native ? await issuer.issue(payload, {
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
  }) : await issuer.issueAdmitted(payload, {
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
    beforeNewCheckout: async () => {
      assertCanStartCheckout?.();
      try { await assertSecureNativeCheckoutPreflight(env); }
      catch {
        throw new DomainError("NATIVE_PHYSICAL_PREPARATION_UNAVAILABLE",
          "Qualified Native cloud workspace preparation is unavailable.", 503, false, payload.correlationId);
      }
      assertCanStartCheckout?.();
      return assertCanStartCheckout;
    },
    beforeSessionAcquire: async ({ snapshot, workspaceScope }) => {
      const claimed = claimedExecutionScope;
      if (
        snapshot.workspaceId !== workspaceScope.workspaceId ||
        workspaceScope.workspaceId !==
          workspaceIdFromExternalId(claimed.workspaceId) ||
        workspaceScope.threadId !== claimed.threadId ||
        workspaceScope.turnId !== claimed.turnId ||
        workspaceScope.runAttemptId !== claimed.runAttemptId
      ) {
        throw new DomainError(
          "RUN_SCOPE_MISMATCH",
          "The claimed Native execution does not own this checkout.",
          409,
          false,
          payload.correlationId,
        );
      }
      return snapshotExecutionDomain({
        version: 1,
        domain: "legioncode_native",
        scope: {
          userId: claimed.userId,
          brainSessionId: claimed.sessionId,
          workspaceId: workspaceScope.workspaceId,
          runId: claimed.runId,
          threadId: claimed.threadId,
          turnId: claimed.turnId,
          runAttemptId: claimed.runAttemptId,
        },
      });
    },
  });
  const checkoutScope = Object.freeze({
    workspaceId: identity.workspaceId,
    threadId: identity.threadId,
    turnId: identity.turnId,
    runAttemptId: identity.runAttemptId,
  });
  onPhase?.("checkout-claim");
  let checkout;
  try {
    checkout = await orchestrator.claimForExecution(checkoutScope, payload.correlationId);
  } catch (error) {
    await issued.executionSession.release();
    // The claim response may have been lost after activation; without a
    // checkout settlement receipt this preparation remains unknown.
    throw error;
  }
  const checkoutLifecycle = new TaskCheckoutRunLifecycle(
    checkout.checkoutId,
    orchestrator,
    issued.executionSession,
  );
  try {
    const claimedCheckout = Object.freeze({
      ...issued,
      checkout: Object.freeze({ ...checkout }),
      workspaceScope: Object.freeze({ ...issued.workspaceScope }),
    });
    onPhase?.("dependencies");
    const dependencies = buildRuntimeDependencies(ctx, env, payload, {
      strict: true,
      issuedTaskCheckout: claimedCheckout,
      pullRequestRepository: session.repository,
      nativeProviderCredentials: nativeCredentials,
    });
    const prepared = await prepareCloudCheckout(env, {
      userId, sessionId, runId, correlationId: payload.correlationId, project: { ...selected, owner: selected.owner, repo: selected.repo },
    }, claimedCheckout, dependencies.runEngineDeps.workspaceBootstrapper, native, onPhase);
    assertCanStartCheckout?.();
    const repoOwner = selected.owner.toLowerCase();
    const repoName = selected.repo.toLowerCase();
    type Bootstrapper = NonNullable<RunEngineDependencies["workspaceBootstrapper"]>;
    let verifyNewBuild: Bootstrapper["bootstrap"] | undefined;
    let assertBuildCanDispatch: (() => void) | undefined;
    const plan = payload.input.mode === "plan";
    // Re-entry can include approved advances. Only a newly issued Build
    // must still be at the exact authorized starting point.
    if (!native && !prepared && (plan ||
        (payload.input.mode === "build" && issued.issuance?.kind !== "existing"))) {
      onPhase?.("environment-bootstrap");
      const bootstrapper = dependencies.runEngineDeps.workspaceBootstrapper;
      const { issuance, workspaceScope, executionSession } = issued;
      const expected = claimedCheckout.checkout;
      const unavailable = () => new DomainError(plan ? "PLAN_CHECKOUT_UNAVAILABLE" : "BUILD_CHECKOUT_UNAVAILABLE",
        plan ? "The private repository checkout could not be verified for planning." :
          "The new repository checkout could not be verified for this build.", 409, false, payload.correlationId);
      if (issuance?.kind !== "new" && issuance?.kind !== "existing") throw unavailable();
      const { snapshot } = issuance;
      if (!(bootstrapper instanceof WorkspaceBootstrapService) ||
          (issuance.kind === "new" && (issuance.checkoutId !== expected.checkoutId || issued.checkout.status !== "ready")) ||
          snapshot.provenance.kind !== "authorized_repository" ||
          snapshot.provenance.authorizedByUserId !== userIdFromExternalId(userId) ||
          snapshot.repository.provider !== "github" ||
          snapshot.repository.owner?.toLowerCase() !== repoOwner ||
          snapshot.repository.name.toLowerCase() !== repoName ||
          (!plan && (snapshot.repository.canonicalUrl.toLowerCase() !== `https://github.com/${repoOwner}/${repoName}` ||
            snapshot.provenance.resolvedRef !== `refs/heads/${snapshot.provenance.requestedRef}` ||
            (selected.branch?.trim() && selected.branch.trim() !== snapshot.provenance.requestedRef))) ||
          snapshot.workspaceId !== expected.workspaceId || snapshot.snapshotId !== expected.snapshotId ||
          snapshot.authorizedTreeId !== expected.startTreeId || snapshot.authorizedCommitId !== issued.authorizedCommitId ||
          expected.status !== "active" || expected.workingBranch !== `task/${expected.checkoutId}` ||
          workspaceScope.root !== expected.filesystemRoot || workspaceScope.runId !== runId ||
          workspaceScope.workspaceId !== expected.workspaceId || workspaceScope.threadId !== expected.threadId ||
          workspaceScope.turnId !== expected.turnId || workspaceScope.runAttemptId !== expected.runAttemptId)
        throw unavailable();

      const leaseSchema = checkoutLeaseSchema(workspaceScope, expected.secureSessionId);
      // A startup Stop can be pending in the runtime before the attempt
      // signal is aborted. Check both synchronously at the transport boundary.
      const assertCanDispatch = () => {
        assertCanStartCheckout?.();
        attemptSignal?.throwIfAborted();
      };
      const assertActive = async () => {
        assertCanDispatch();
        const handle = await executionSession.acquire();
        assertCanDispatch();
        // acquire() retains the tool session. A new Build also needs a live
        // observation of the original lease, without renewal or replacement.
        const original = plan ? handle : await new SecureExecutionSessionClient(
          env, sessionId, runId, workspaceScope, {
            secureSessionId: expected.secureSessionId, leaseId: expected.leaseId,
            sandboxId: expected.sandboxId, generation: expected.generation,
          },
        ).borrowOriginal();
        assertCanDispatch();
        const current = await orchestrator.resolveActiveCheckout(checkoutScope, payload.correlationId);
        assertCanDispatch();
        const now = Date.now();
        for (const session of plan ? [handle] : [handle, original]) {
          const lease = session.lease;
          const binding = leaseSchema.safeParse(lease);
          if (session.token !== original.token || session.nativeSandboxBinding || lease.executionDomainDigest !== undefined ||
              !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now ||
              !binding.success || binding.data.expiresAt <= now ||
              session.sessionId !== expected.secureSessionId || lease.leaseId !== expected.leaseId ||
              lease.sandboxId !== expected.sandboxId || lease.generation !== expected.generation) throw unavailable();
        }
        if (current.status !== "active" || ![issued.checkout, current].every(row =>
              row.workspaceId === expected.workspaceId && row.threadId === expected.threadId &&
              row.turnId === expected.turnId && row.runAttemptId === expected.runAttemptId &&
              row.checkoutId === expected.checkoutId && row.snapshotId === expected.snapshotId &&
              row.secureSessionId === expected.secureSessionId && row.leaseId === expected.leaseId &&
              row.sandboxId === expected.sandboxId && row.generation === expected.generation &&
              row.filesystemRoot === expected.filesystemRoot && row.gitDir === expected.gitDir &&
              row.indexFile === expected.indexFile && row.workingBranch === expected.workingBranch &&
              row.startTreeId === expected.startTreeId)) throw unavailable();
      };
      // Derive the clone URL from the authenticated GitHub selection. A client
      // URL cannot redirect credentials or substitute another repository.
      const request = { runId, mode: "read_only" as const,
        repositoryContext: { owner: selected.owner, repo: selected.repo, branch: selected.branch } };
      const verify = async (kind: typeof issuance.kind) => {
        const result = await bootstrapper.preparePinnedCheckout(request, kind, assertActive, assertCanDispatch);
        assertCanDispatch();
        if (result.status !== "ready") throw unavailable();
        if (!plan) {
          // Check the materialized tree without setting the artifact baseline.
          // Progress restoration and baseline capture still belong to the runner.
          const git = new SecureGitArtifactClient(env, sessionId, runId, workspaceScope, executionSession, assertCanDispatch);
          const tree = await git.captureWorktreeSnapshot();
          await assertActive();
          if (tree.headSha !== snapshot.authorizedCommitId || tree.treeSha !== snapshot.authorizedTreeId) throw unavailable();
        }
        return result;
      };
      await verify(issuance.kind);
      if (!plan) {
        // Setup authority ends here. A missing checkout at the runner is a
        // failure, even if the same request just initialized it successfully.
        verifyNewBuild = () => verify("existing");
        assertBuildCanDispatch = assertCanDispatch;
      } else if (payload.resumeSnapshotRef) {
        if (!issued.restoreWorkspaceProgress) throw unavailable();
        await issued.restoreWorkspaceProgress(assertCanDispatch);
        await verify("existing");
      }
      assertCanDispatch();
    }
    onPhase?.("artifacts");
    const artifactScope = Object.freeze({
      userId,
      workspaceId,
      sessionId,
      threadId: identity.threadId,
      turnId: identity.turnId,
      runAttemptId: identity.runAttemptId,
      issued: claimedCheckout,
      repoOwner,
      repoName,
      repoUrl: `https://github.com/${repoOwner}/${repoName}`,
    });
    const artifacts = native ? undefined : createEditArtifactCoordinator({
      env,
      userId,
      workspaceId,
      identity,
      runId,
      sessionId,
      repositoryContext: selected,
      workspaceScope: issued.workspaceScope,
      executionSession: issued.executionSession,
    });
    const artifactBucket = env.EDIT_ARTIFACTS;
    const gitSnapshots = native ? undefined : new SecureRuntimeGitSnapshotPort(
      new SecureGitArtifactClient(
        env,
        sessionId,
        runId,
        issued.workspaceScope,
        issued.executionSession,
      ),
      artifactBucket
        ? {
            bucket: artifactBucket,
            userId: userIdFromExternalId(userId),
            workspaceId: workspaceIdFromExternalId(workspaceId),
            threadId: identity.threadId,
            sourceRunId: runId,
            sourceTurnId: identity.turnId,
            sourceRunAttemptId: identity.runAttemptId,
            baseSnapshotId: issued.checkout.snapshotId,
            baseCommitSha: issued.authorizedCommitId,
          }
        : undefined,
      treeId => artifacts?.setBaseline(treeId),
    );
    const buildCheckoutIntent = Object.freeze({
      version: 1 as const,
      checkoutId: checkout.checkoutId,
      snapshotId: checkout.snapshotId,
      repositoryUrl: artifactScope.repoUrl,
      authorizedCommitId: issued.authorizedCommitId,
      authorizedTreeId: checkout.startTreeId,
      workingBranch: checkout.workingBranch,
      root: checkout.filesystemRoot,
    });
    const verifySignedBuildBase = async () => {
      assertCanStartCheckout?.();
      const expectedCheckout = claimedCheckout.checkout;
      const executionSession = claimedCheckout.executionSession;
      const unavailable = {
        status: "sync-failed" as const,
        message: "The original Native workspace could not be verified for this build.",
      };
      if (!executionSession.verifyNativeCheckoutBuildBase || expectedCheckout.status !== "active") return unavailable;
      try {
        const original = await executionSession.verifyNativeCheckoutBuildBase(buildCheckoutIntent);
        const current = await orchestrator.resolveActiveCheckout(checkoutScope, payload.correlationId);
        const leaseExpiry = (original.lease as { expiresAt?: unknown }).expiresAt;
        const now = Date.now();
        if (!Number.isFinite(original.expiresAt) || original.expiresAt <= now ||
          typeof leaseExpiry !== "number" || !Number.isFinite(leaseExpiry) || leaseExpiry <= now ||
          original.sessionId !== expectedCheckout.secureSessionId || original.lease.leaseId !== expectedCheckout.leaseId ||
          original.lease.sandboxId !== expectedCheckout.sandboxId || original.lease.generation !== expectedCheckout.generation ||
          current.checkoutId !== expectedCheckout.checkoutId || current.snapshotId !== expectedCheckout.snapshotId ||
          current.secureSessionId !== expectedCheckout.secureSessionId || current.leaseId !== expectedCheckout.leaseId ||
          current.sandboxId !== expectedCheckout.sandboxId || current.generation !== expectedCheckout.generation ||
          current.filesystemRoot !== expectedCheckout.filesystemRoot || current.gitDir !== expectedCheckout.gitDir ||
          current.indexFile !== expectedCheckout.indexFile || current.workingBranch !== expectedCheckout.workingBranch ||
          current.startTreeId !== expectedCheckout.startTreeId) return unavailable;
      } catch {
        return unavailable;
      } finally {
        assertCanStartCheckout?.();
      }
      return { status: "ready" as const };
    };
    // Title inference can start as soon as resources return. The runner must
    // still verify the original checkout again before mutation capture.
    if (native && payload.input.mode === "build") {
      const proof = await verifySignedBuildBase();
      if (proof.status !== "ready") {
        throw new DomainError("NATIVE_BUILD_BASE_UNAVAILABLE", proof.message, 503, false, payload.correlationId);
      }
    }
    const verifyBuild = native ? verifySignedBuildBase : verifyNewBuild;
    const snapshots = gitSnapshots ?? new SecureNativeRuntimeGitSnapshotPort({
      runId: RunIdSchema.parse(runId),
      turnId: identity.turnId,
      filesystemRoot: checkout.filesystemRoot,
    }, async () => {
      const executionSession = claimedCheckout.executionSession;
      if (!executionSession.bindNativeCheckoutSnapshots)
        throw new Error("NATIVE_SNAPSHOT_ORIGINAL_UNAVAILABLE");
      return await executionSession.bindNativeCheckoutSnapshots(buildCheckoutIntent);
    }, attemptSignal);
    return {
      agent: dependencies.agent,
      cloudContext: prepared?.context,
      drainProviderRequests: dependencies.drainProviderRequests,
      runEngineDeps: {
        ...dependencies.runEngineDeps,
        reviewedGit: native ? undefined : reviewedGitClient(env, userId, sessionId, claimedCheckout,
          () => orchestrator.resolveActiveCheckout(checkoutScope, payload.correlationId),
          () => resolveCommitIdentityForStoredOAuthSession(env, userId), attemptSignal),
        workspaceBootstrapper: !verifyBuild ? prepared?.bootstrapper ?? dependencies.runEngineDeps.workspaceBootstrapper : {
          async bootstrap(request) {
            const { runId: requestedRunId, repositoryContext } = request;
            if (requestedRunId !== runId || repositoryContext.owner?.toLowerCase() !== repoOwner ||
              repositoryContext.repo?.toLowerCase() !== repoName || repositoryContext.branch !== selected.branch ||
              repositoryContext.baseUrl !== selected.baseUrl) return { status: "invalid-context" };
            return verifyBuild(request);
          },
        },
        approvalGrants: new BrainApprovalGrantReader(env),
        gitSnapshots: snapshots,
        ownsNativeCommands: native,
        createTurnArtifactPort: ({ run, turnId, runAttemptId }) => {
          if (
            run.id !== runId ||
            run.threadId !== artifactScope.threadId ||
            turnId !== artifactScope.turnId ||
            runAttemptId !== artifactScope.runAttemptId
          ) {
            throw new Error("Artifact scope differs from the admitted runtime attempt");
          }
          return new CanonicalRuntimeTurnArtifactPort(env, { ...artifactScope, run });
        },
        ...(artifacts ? {
          runEventListener: (event: Parameters<typeof artifacts.handleEvent>[0]) => artifacts.handleEvent(event),
        } : {}),
        prepareMutationCapture: async () => {
          if (artifacts) {
            assertBuildCanDispatch?.();
            await issued.restoreWorkspaceProgress?.(assertBuildCanDispatch);
            assertBuildCanDispatch?.();
            return;
          }
          if (issued.restoreWorkspaceProgress)
            throw new DomainError("RESUME_WORKSPACE_RESTORE_FAILED",
              "Saved workspace progress cannot be restored into this Native checkout.", 503, false, payload.correlationId);
        },
      },
      workspace: {
        filesystemRoot: checkout.filesystemRoot,
        workingBranch: checkout.workingBranch,
        authorizedCommitId: issued.authorizedCommitId,
        artifactNamespace: `task-checkouts/${checkout.checkoutId}`,
      },
      artifacts,
      checkoutLifecycle,
      checkoutId: checkout.checkoutId,
      hooks: new ProductionHookOrchestrator(env, {
        userId,
        workspaceId,
        runId,
        threadId: identity.threadId,
        turnId: identity.turnId,
        runAttemptId: identity.runAttemptId,
        workspaceRoot: checkout.filesystemRoot,
        prompt: payload.input.prompt,
        selectedMode: payload.input.mode === "plan" ? "plan" : "auto_edit",
        backendId: payload.input.executionBackend,
      }),
    };
  } catch (error) {
    try {
      await checkoutLifecycle.settle({
        status: "failed",
        failureCode: "RUN_PIPELINE_FAILED",
      });
    } finally {
      await checkoutLifecycle.release();
    }
    // A void secure release can include a missing-session response. Without
    // an exact physical closure receipt, failed exposed preparation stays unknown.
    throw error;
  }
}
