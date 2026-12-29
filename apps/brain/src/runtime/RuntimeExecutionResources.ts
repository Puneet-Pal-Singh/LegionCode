import { resolveCommitIdentityForStoredOAuthSession } from "../services/git/GitCommitIdentityService";
import { reviewedGitClient } from "../services/git/ReviewedGitClient";
import { describeCloudCheckout, checkoutAuthority, prepareCloudCheckout, resolvePinnedCloudCheckout, readChatPin, sameCheckout, type CloudCheckoutPhase } from "./task-workspaces/CloudCheckout";
import { nativePreparedArchive } from "./task-workspaces/NativeCheckoutBootstrap";
import { snapshotExecutionDomain } from "@repo/worker-protocol/private/execution-domain";
import type {
  IAgent,
  RunEngineDependencies,
  RuntimeKernelNativeRunnerInput,
} from "@legioncode/execution-engine/runtime";
import {
  cloudReportSender,
  isCloudExploreRun,
  RunIdSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import type { Env } from "../types/ai";
import { parseNativeProviderBindingForAdmission, type TurnAdmissionRecord } from "@repo/persistence";
import type { NativeProviderCredentialContext } from "../services/providers/NativeProviderCredentialResolver";
import { DomainError } from "../domain/errors";
import { withTranscriptRepository } from "../services/sessions/TranscriptPersistenceFactory";
import { retainFailedWorkspace } from "../services/edit-artifacts/FailedWorkspaceRecovery";
import { SecureGitArtifactClient } from "../services/edit-artifacts/SecureGitArtifactClient";
import { createEditArtifactCoordinator } from "../services/edit-artifacts/EditArtifactCaptureService";
import { CanonicalRuntimeTurnArtifactPort } from "../services/edit-artifacts/CanonicalRuntimeTurnArtifactPort";
import { SecureRuntimeGitSnapshotPort, SecureNativeRuntimeGitSnapshotPort } from "../services/edit-artifacts/SecureRuntimeGitSnapshotPort";
import { BrainApprovalGrantReader } from "../services/lifecycle/BrainApprovalGrantReader";
import { ProductionHookOrchestrator } from "../services/hooks/ProductionHookOrchestrator";
import { buildRuntimeDependencies } from "./factories/ExecutionGatewayFactory";
import { WorkspaceBootstrapService } from "./services/WorkspaceBootstrapService";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import { settleEmptyRuntimeLifecycle } from "./RuntimeLifecycleSettlement";
import { TaskCheckoutIssuer } from "./task-workspaces/TaskCheckoutIssuer";
import { TaskCheckoutExecutionOrchestrator } from "./task-workspaces/TaskCheckoutExecutionOrchestrator";
import { TaskCheckoutRunLifecycle } from "./task-workspaces/TaskCheckoutRunLifecycle";
import { trackProviderDrain } from "./NativeReceiptReplay";
import type { NativePreparationCleanupReceipt } from "./RetainedNativeAttempt";
import {
  resolveSecureCloudCapabilities, SecureExecutionSessionClient,
  type SecureExecutionSessionHandle, type RegisterPlan,
} from "../services/secure-execution/SecureExecutionSessionClient";

interface RuntimeExecutionResources {
  readonly agent: IAgent | undefined;
  readonly runEngineDeps: RunEngineDependencies;
  readonly drainProviderRequests: () => Promise<void>;
  readonly workspace: RuntimeKernelNativeRunnerInput["workspace"];
  readonly artifacts?: ReturnType<typeof createEditArtifactCoordinator>;
  readonly captureFailure?: (store: RuntimeKernelNativeRunnerInput["lifecycleEvents"]) => Promise<void>;
  readonly checkoutLifecycle?: TaskCheckoutRunLifecycle;
  readonly checkoutId?: string;
  readonly cloudContext?: string;
  readonly buildGuard?: {
    assertActive(): Promise<void>;
    assertCanDispatch(): void;
    settleFailure(error: unknown, store: RuntimeKernelNativeRunnerInput["lifecycleEvents"]): Promise<"interrupted">;
  };
  readonly hooks?: ProductionHookOrchestrator;
}

type PreparationPhase = "checkout-issue" | "checkout-claim" | "dependencies" | CloudCheckoutPhase | "artifacts";

/** Resource capability comes from the owned saved chat, never the mutable global repository. */
export async function prepareRuntimeExecutionResources(
  ctx: object,
  env: Env,
  payload: ExecuteRunPayload,
  admission: Pick<TurnAdmissionRecord, "clientMessageId" | "originalPromptId">,
  nativeCredentials?: NativeProviderCredentialContext,
  failureCleanup?: (receipt: NativePreparationCleanupReceipt) => void,
  assertCanStartCheckout?: () => void,
  attemptSignal?: AbortSignal,
  onPhase?: (phase: PreparationPhase) => void,
  registerPlan?: RegisterPlan,
): Promise<RuntimeExecutionResources> {
  let exposurePossible = false;
  try {
    const reportSender = cloudReportSender(admission.clientMessageId) ?? cloudReportSender(admission.originalPromptId ?? "");
    const resources = await prepareOwnedRuntimeResources(ctx, env, payload, nativeCredentials, {
      expose: () => { exposurePossible = true; }, closed: receipt => failureCleanup?.(receipt),
    }, assertCanStartCheckout, attemptSignal, onPhase, registerPlan, reportSender);
    if (!nativeCredentials) return resources;
    return { ...resources, drainProviderRequests: trackProviderDrain(
      ctx, nativeCredentials.scope, resources.drainProviderRequests,
    ) };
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
  registerPlan?: RegisterPlan,
  reportSender?: string | null,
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
  if (isCloudExploreRun(runId) && (payload.input.mode !== "plan" ||
      payload.input.metadata?.permissionPolicy?.productMode !== "ask_always")) {
    throw new DomainError("RUN_SCOPE_MISMATCH", "Cloud Explore requires a read-only turn.", 409, false, payload.correlationId);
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
  const conversationOnly = (): RuntimeExecutionResources => ({
    ...buildRuntimeDependencies(ctx, env, payload, {
      strict: true,
      issuedTaskCheckout: null,
      nativeProviderCredentials: nativeCredentials,
    }),
    workspace: null,
  });
  const selected = payload.input.repositoryContext && Object.freeze({ ...payload.input.repositoryContext });
  if (session.repository === null) {
    if (selected || payload.resumeSnapshotRef || reportSender)
      throw new DomainError(
        "RUN_SCOPE_MISMATCH",
        "A projectless conversation cannot acquire repository resources.",
        409,
        false,
        payload.correlationId,
      );
    return conversationOnly();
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
  // Only the claimed admission can select this restricted mode. Never pass
  // another chat's history, credentials or checkout to the recipient.
  if (reportSender) {
    const linked = await withTranscriptRepository(env, async store => {
      if (reportSender === sessionId) {
        const { sessions } = await store.listSessions(userId, sessionId);
        return sessions.some(row => row.id === sessionId && row.userId === userId &&
          row.workspaceId === workspaceId && !row.archivedAt && row.dispatch?.owner === userId &&
          row.dispatch.source.kind === "local");
      }
      const sender = await store.findSessionScope(userId, { sessionId: reportSender });
      return sender?.id === reportSender && sender.userId === userId && sender.workspaceId === workspaceId &&
        sender.repository === session.repository;
    });
    if (!linked || session.workspaceId !== workspaceId || session.threadId !== identity.threadId ||
        payload.resumeSnapshotRef || payload.input.mode !== "plan" ||
        payload.input.metadata?.permissionPolicy?.productMode !== "ask_always") {
      throw new DomainError("RUN_SCOPE_MISMATCH", "Cloud messages require two owned chats in the same project and read-only access.",
        409, false, payload.correlationId);
    }
    return conversationOnly();
  }
  const orchestrator = new TaskCheckoutExecutionOrchestrator(env);
  // A deployment chooses its checkout authority before admission. A failed
  // signed preflight must never retry through the unmarked issuer.
  // Stop can be pending before the attempt signal is aborted.
  const assertCanDispatch = () => {
    assertCanStartCheckout?.();
    attemptSignal?.throwIfAborted();
  };
  assertCanDispatch();
  const { authority, workspaceChecks } = await resolveSecureCloudCapabilities(env).catch(() => {
    throw new DomainError("NATIVE_PHYSICAL_PREPARATION_UNAVAILABLE",
      "Cloud checkout authorization is unavailable. Verify the secure deployment and retry.", 503, true, payload.correlationId);
  });
  const native = authority === "signed";
  assertCanDispatch();
  // Authority can change after admission. Signed Build has no patch restore
  // operation, so reject before pinning an environment or issuing a checkout.
  if (native && payload.input.mode === "build" && payload.resumeSnapshotRef)
    throw new DomainError("RESUME_WORKSPACE_RESTORE_FAILED",
      "Saved workspace progress cannot be restored into this Native checkout.", 409, false, payload.correlationId);
  const scope = { userId, sessionId, runId, correlationId: payload.correlationId,
    project: { ...selected, owner: selected.owner, repo: selected.repo } };
  const selection = await resolvePinnedCloudCheckout(env, scope, authority, onPhase);
  assertCanDispatch();
  ownership.expose();
  onPhase?.("checkout-issue");
  const issuer = new TaskCheckoutIssuer(env, undefined, undefined,
    !native && payload.input.mode === "build" ? input => new SecureExecutionSessionClient(
      env, input.sessionId, input.runId, input.workspaceScope, input.persistedReference,
      input.executionDomain, input.nativeCheckoutIntent, async () => {
        const prepared = await readChatPin(env, userId, sessionId);
        assertCanDispatch();
        return !prepared;
      },
    ) : undefined);
  const issued = !native ? await issuer.issue(payload, {
    planGuard: registerPlan && { register: registerPlan, check: assertCanDispatch },
    selection,
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
  }) : await issuer.issueAdmitted(payload, {
    selection,
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
    beforeNewCheckout: async () => {
      assertCanDispatch();
      return assertCanDispatch;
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
    const resolveActiveCheckout = () => orchestrator.resolveActiveCheckout(checkoutScope, payload.correlationId);
    const savedPlan = payload.input.mode === "plan" ? payload.resumeSnapshotRef : undefined;
    const unverified = () => new DomainError("PLAN_CHECKOUT_UNAVAILABLE",
      "The saved Plan workspace could not be verified.", 409, false, payload.correlationId);
    if (savedPlan && (checkout.snapshotId !== savedPlan.baseSnapshotId ||
        issued.authorizedCommitId !== savedPlan.baseCommitSha ||
        checkout.status !== "active" || !sameCheckout(issued.checkout, checkout))) throw unverified();

    const verifyResumedPlan = async () => {
      assertCanDispatch();
      if (native || !savedPlan) throw unverified();
      const git = new SecureGitArtifactClient(env, sessionId, runId, claimedCheckout.workspaceScope,
        issued.executionSession, assertCanDispatch, claimedCheckout.checkout);
      const current = await git.captureWorktreeSnapshot().catch(() => {
        assertCanDispatch();
        throw unverified();
      });
      assertCanDispatch();
      if (current.headSha !== savedPlan.baseCommitSha || current.treeSha !== savedPlan.terminalTreeSha)
        throw unverified();
    };
    assertCanDispatch();
    // Ordinary Build must prove its physical reservation before inference.
    // Only a fresh pinned environment can wait for the first tool.
    const deferCheckout = env.ENVIRONMENT === "development" && !native && issued.fresh &&
      !!selection.snapshot && payload.input.mode === "build" && !payload.resumeSnapshotRef && !issued.restoreWorkspaceProgress;
    const restorePreparedBuild = !native && !!selection.snapshot && payload.input.mode === "build" && !!issued.restoreWorkspaceProgress;
    if (restorePreparedBuild && !attemptSignal)
      throw new DomainError("BUILD_CHECKOUT_UNAVAILABLE", "Build restore requires a live attempt.", 409, false, payload.correlationId);
    const prepare = (signal?: AbortSignal) => prepareCloudCheckout(env, scope, claimedCheckout,
      dependencies.runEngineDeps.workspaceBootstrapper, native, selection, {
        issuedCheckout: issued.checkout, resolveActiveCheckout,
        assertCanDispatch: () => { signal?.throwIfAborted(); assertCanDispatch(); },
        restoreBuildSignal: restorePreparedBuild ? attemptSignal : undefined,
        verifyResumedPlan: savedPlan && !native ? verifyResumedPlan : undefined,
      }, onPhase);
    const prepared = deferCheckout ? undefined : await prepare();
    const prepareWorkspaceOnFirstTool = deferCheckout ? async (signal: AbortSignal) => {
      signal.throwIfAborted();
      assertCanDispatch();
      const restored = await prepare(signal);
      if (!restored?.verifyReady) throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE",
        "Could not verify the pinned checkout.", 409, false, payload.correlationId);
      await restored.verifyReady();
      signal.throwIfAborted();
      assertCanDispatch();
    } : undefined;
    assertCanDispatch();
    if (prepared && savedPlan && !native) {
      // The environment receipt covers the layer. Recheck the resulting worktree.
      await verifyResumedPlan();
      if (!prepared.verifyReady) throw unverified();
      await prepared.verifyReady();
      assertCanDispatch();
    }
    const repoOwner = selected.owner.toLowerCase();
    const repoName = selected.repo.toLowerCase();
    const ordinaryBuild = !native && !deferCheckout && !prepared && payload.input.mode === "build";
    let reservation: string | undefined;
    let buildGuard: { assertActive(): Promise<void>; assertCanDispatch(): void } | undefined;
    let workspaceBootstrapper = prepared?.bootstrapper ?? dependencies.runEngineDeps.workspaceBootstrapper;
    if (!native && !deferCheckout && !prepared) {
      if (!ordinaryBuild) onPhase?.("environment-bootstrap");
      const bootstrapper = dependencies.runEngineDeps.workspaceBootstrapper;
      const { issuance, executionSession } = issued;
      const expected = claimedCheckout.checkout;
      const unavailable = () => ordinaryBuild
        ? new DomainError("BUILD_CHECKOUT_UNAVAILABLE", "Build checkout verification is unavailable.", 409, false, payload.correlationId)
        : new DomainError("PLAN_CHECKOUT_UNAVAILABLE",
          "The private repository checkout could not be verified for planning.", 409, false, payload.correlationId);
      if (issuance?.kind !== "new" && issuance?.kind !== "existing") throw unavailable();
      const { snapshot } = issuance;
      if (!(bootstrapper instanceof WorkspaceBootstrapService) ||
          (issuance.kind === "new" && (issuance.checkoutId !== expected.checkoutId || issued.checkout.status !== "ready")) ||
          snapshot.provenance.kind !== "authorized_repository" ||
          snapshot.provenance.authorizedByUserId !== userIdFromExternalId(userId) ||
          snapshot.repository.provider !== "github" ||
          snapshot.repository.owner?.toLowerCase() !== selected.owner.toLowerCase() ||
          snapshot.repository.name.toLowerCase() !== selected.repo.toLowerCase() ||
          snapshot.workspaceId !== expected.workspaceId || snapshot.snapshotId !== expected.snapshotId ||
          snapshot.authorizedTreeId !== expected.startTreeId || snapshot.authorizedCommitId !== issued.authorizedCommitId ||
          expected.workingBranch !== `task/${expected.checkoutId}`) throw unavailable();

      const { verify, borrow } = checkoutAuthority(env, sessionId, runId, claimedCheckout, unavailable, "serialized");
      const physical = ordinaryBuild ? new SecureExecutionSessionClient(env, sessionId, runId,
        claimedCheckout.workspaceScope, {
          secureSessionId: expected.secureSessionId, leaseId: expected.leaseId,
          sandboxId: expected.sandboxId, generation: expected.generation,
        }) : undefined;
      // Only the initial status may establish a reservation. Later borrows
      // must prove continuity even if the logical lease has not changed.
      let validUntil = 0;
      const assertActive = async (live?: SecureExecutionSessionHandle) => {
        assertCanDispatch();
        const original = await executionSession.acquire();
        assertCanDispatch();
        const current = await resolveActiveCheckout();
        assertCanDispatch();
        if (current.status !== "active" || !sameCheckout(issued.checkout, expected) ||
            !sameCheckout(current, expected)) throw unavailable();
        // The session client caches acquisition. Borrow the stored physical generation anew.
        if (ordinaryBuild) {
          live = reservation && physical ? await physical.borrowBuild(reservation, attemptSignal) : await borrow();
          assertCanDispatch();
          if (!live) throw unavailable();
        }
        const now = Date.now();
        const originalLease = verify(original, now);
        if (live) {
          const lease = verify(live, now);
          if (live.token !== original.token || live.expiresAt !== original.expiresAt ||
              live.reservationId !== original.reservationId || lease.expiresAt !== originalLease.expiresAt ||
              (ordinaryBuild && lease.correlationId !== originalLease.correlationId)) throw unavailable();
          validUntil = Math.min(live.expiresAt, lease.expiresAt);
        }
        return original;
      };
      if (physical) {
        if (!sameCheckout(issued.checkout, expected) ||
            (issued.checkout.status !== "ready" && issued.checkout.status !== "active") ||
            expected.workspaceId !== workspaceIdFromExternalId(identity.workspaceId) ||
            expected.threadId !== identity.threadId || expected.turnId !== identity.turnId ||
            expected.runAttemptId !== identity.runAttemptId) throw unavailable();
        const guard = {
          issuance: issuance.kind,
          async observeStatus() {
            try {
              const session = await assertActive();
              if (reservation) throw unavailable();
              const observed = await physical.observeBuildStatus(session, issued.authorizedCommitId,
                guard.assertCanDispatch, attemptSignal);
              reservation = observed.proof;
              await guard.assertActive();
              return observed.output;
            } catch {
              assertCanDispatch();
              throw unavailable();
            }
          },
          async assertActive() {
            try {
              await assertActive();
              assertCanDispatch();
            } catch {
              assertCanDispatch();
              throw unavailable();
            }
          },
          assertCanDispatch() {
            assertCanDispatch();
            if (Date.now() >= validUntil) throw unavailable();
          },
        };
        let phase: "initial" | "checking" | "ready" | "revoked" = "initial";
        buildGuard = {
          async assertActive() {
            assertCanDispatch();
            if (phase !== "ready" || !reservation) throw unavailable();
            try {
              await guard.assertActive();
            } catch (error) {
              phase = "revoked";
              throw error;
            }
          },
          assertCanDispatch() {
            guard.assertCanDispatch();
            if (phase !== "ready") throw unavailable();
          },
        };
        dependencies.bindBuildGuard(buildGuard);
        workspaceBootstrapper = {
          async bootstrap(request) {
            assertCanDispatch();
            if (phase !== "initial" || request.repositoryContext.owner?.toLowerCase() !== repoOwner ||
                request.repositoryContext.repo?.toLowerCase() !== repoName ||
                request.repositoryContext.branch !== selected.branch) throw unavailable();
            phase = "checking";
            const result = await bootstrapper.bootstrap({
              ...request, repositoryContext: { owner: selected.owner, repo: selected.repo, branch: selected.branch },
            }, guard);
            assertCanDispatch();
            if (result.status === "ready") {
              if (!reservation) throw unavailable();
              phase = "ready";
            }
            return result;
          },
        };
      } else {
        // Derive the clone URL from the authenticated GitHub selection. A client
        // URL cannot redirect credentials or substitute another repository.
        const assertPlanActive = async () => { await assertActive(); };
        const request = { runId, mode: "read_only" as const,
          repositoryContext: { owner: selected.owner, repo: selected.repo, branch: selected.branch } };
        const ready = await bootstrapper.preparePlan(request, issued.savedPlan ? "existing" : issuance.kind, assertPlanActive, assertCanDispatch);
        assertCanDispatch();
        if (ready.status !== "ready") throw unavailable();
        if (issued.savedPlan) {
          if (!savedPlan || issued.restoreWorkspaceProgress) throw unavailable();
          await assertActive();
          await verifyResumedPlan();
        } else if (payload.resumeSnapshotRef) {
          if (!issued.restoreWorkspaceProgress) throw unavailable();
          await issued.restoreWorkspaceProgress(assertCanDispatch);
          const restored = await bootstrapper.preparePlan(request, "existing", assertPlanActive, assertCanDispatch);
          assertCanDispatch();
          if (restored.status !== "ready") throw unavailable();
        }
        // Both acquire and borrow cache their handles. Read the stored original
        // once after the final status without taking over Git or release.
        const live = await borrow().catch(() => {
          assertCanDispatch();
          throw unavailable();
        });
        await assertActive(live);
        assertCanDispatch();
      }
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
    const gitClient = native ? undefined : new SecureGitArtifactClient(env, sessionId, runId,
      issued.workspaceScope, issued.executionSession);
    const gitSnapshots = !gitClient ? undefined : new SecureRuntimeGitSnapshotPort(
      gitClient,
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
      prepared: nativePreparedArchive(selection.snapshot),
      repositoryUrl: artifactScope.repoUrl,
      authorizedCommitId: issued.authorizedCommitId,
      authorizedTreeId: checkout.startTreeId,
      workingBranch: checkout.workingBranch,
      root: checkout.filesystemRoot,
    });
    const verifySignedBase = async () => {
      assertCanDispatch();
      const expectedCheckout = claimedCheckout.checkout;
      const executionSession = claimedCheckout.executionSession;
      const unavailable = {
        status: "sync-failed" as const,
        message: "The original Native workspace could not be verified for this build.",
      };
      if (!executionSession.verifyNativeCheckoutBuildBase || expectedCheckout.status !== "active") return unavailable;
      try {
        const original = await executionSession.verifyNativeCheckoutBuildBase(buildCheckoutIntent);
        assertCanDispatch();
        const current = await resolveActiveCheckout();
        const leaseExpiry = (original.lease as { expiresAt?: unknown }).expiresAt;
        const now = Date.now();
        if (!Number.isFinite(original.expiresAt) || original.expiresAt <= now ||
          typeof leaseExpiry !== "number" || !Number.isFinite(leaseExpiry) || leaseExpiry <= now ||
          original.sessionId !== expectedCheckout.secureSessionId || original.lease.leaseId !== expectedCheckout.leaseId ||
          original.lease.sandboxId !== expectedCheckout.sandboxId || original.lease.generation !== expectedCheckout.generation ||
          current.status !== "active" || !sameCheckout(current, expectedCheckout)) return unavailable;
      } catch {
        return unavailable;
      } finally {
        assertCanDispatch();
      }
      return { status: "ready" as const };
    };
    // Title inference can start as soon as resources return. The runner must
    // still verify the original checkout again before mutation capture.
    if (native && payload.input.mode === "build") {
      const proof = await verifySignedBase();
      if (proof.status !== "ready") {
        throw new DomainError("NATIVE_BUILD_BASE_UNAVAILABLE", proof.message, 503, false, payload.correlationId);
      }
    }
    const nativeSnapshots = native ? new SecureNativeRuntimeGitSnapshotPort({
      runId: RunIdSchema.parse(runId),
      turnId: identity.turnId,
      filesystemRoot: checkout.filesystemRoot,
    }, async () => {
      const executionSession = claimedCheckout.executionSession;
      if (!executionSession.bindNativeCheckoutSnapshots)
        throw new Error("NATIVE_SNAPSHOT_ORIGINAL_UNAVAILABLE");
      const original = await executionSession.bindNativeCheckoutSnapshots(buildCheckoutIntent);
      if (savedPlan) assertCanDispatch();
      return original;
    }, attemptSignal) : undefined;
    if (nativeSnapshots && savedPlan) {
      // Plan skips mutation capture. Only the bound original can attest its live tree.
      assertCanDispatch();
      const current = await nativeSnapshots.captureStartSnapshot({
        workspace: { runId: RunIdSchema.parse(runId), filesystemRoot: checkout.filesystemRoot },
        snapshotKey: identity.turnId,
      }).catch(() => {
        assertCanDispatch();
        throw unverified();
      });
      assertCanDispatch();
      if (current.headSha !== savedPlan.baseCommitSha || current.treeId !== savedPlan.terminalTreeSha ||
          (await verifySignedBase()).status !== "ready") throw unverified();
      assertCanDispatch();
    }
    const settleBuildStop = async (store: RuntimeKernelNativeRunnerInput["lifecycleEvents"], reason: string) => {
      // Before kernel startup only the empty lifecycle can be settled. Confirm
      // the durable winner before the run owner settles and releases the checkout.
      const result = await settleEmptyRuntimeLifecycle({
        store,
        identity: { ...identity, workspaceId: workspaceIdFromExternalId(identity.workspaceId) },
        outcome: { type: "interrupted", reason },
      });
      const terminal = "terminalEvent" in result ? result.terminalEvent : undefined;
      if (terminal?.type !== "turn.interrupted" || terminal.turnId !== identity.turnId ||
          terminal.runAttemptId !== identity.runAttemptId || terminal.threadId !== identity.threadId)
        throw new DomainError("RUNTIME_TERMINAL_SETTLEMENT_MISSING",
          "Build interruption could not be confirmed.", 502, false, payload.correlationId);
      return "interrupted" as const;
    };
    const settlePreparationFailure = async (error: unknown, store: RuntimeKernelNativeRunnerInput["lifecycleEvents"]) => {
      const stopped = attemptSignal?.aborted && error instanceof DOMException && error.name === "AbortError";
      if (stopped) {
        return await settleBuildStop(store, "Build stopped during workspace preparation.")
          .catch(() => { throw error; });
      }
      await settleEmptyRuntimeLifecycle({
        store,
        identity: { ...identity, workspaceId: workspaceIdFromExternalId(identity.workspaceId) },
        outcome: { type: "failed", failure: {
          code: "workspace_prepare_failed",
          message: error instanceof DomainError && error.code === "BUILD_CHECKOUT_UNAVAILABLE"
            ? "Build checkout verification is unavailable."
            : "Saved Build workspace progress could not be restored.",
          retryable: false,
          correlationId: null,
          details: null,
        } },
      }).catch(() => {
        // An unreadable receipt cannot replace the restore error.
        throw error;
      });
      throw error;
    };
    return {
      agent: dependencies.agent,
      cloudContext: [
        native
          ? "This verified Cloud checkout supports permitted shell commands in an isolated namespace with private loopback only. Runtime network, environment secrets, desktop and SSH are unavailable. Use installed dependencies and report blocked operations."
          : workspaceChecks
          ? "Bash runs each check on a fresh offline copy of the current edited files with setup dependencies. No Git metadata or credentials are copied. Use file tools for lasting edits and Git tools for status. Build outputs disappear after each command."
          : "This Cloud checkout has no authorized shell. Explicitly report unavailable command execution or verification if requested. Do not claim a build passed without tool evidence.",
        deferCheckout ? describeCloudCheckout(scope, issued, selection) : prepared?.context,
      ].filter(Boolean).join("\n"),
      buildGuard: buildGuard && { ...buildGuard, settleFailure: settlePreparationFailure },
      drainProviderRequests: dependencies.drainProviderRequests,
      runEngineDeps: {
        ...dependencies.runEngineDeps,
        reviewedGit: native ? undefined : reviewedGitClient(env, userId, sessionId, claimedCheckout,
          resolveActiveCheckout,
          () => resolveCommitIdentityForStoredOAuthSession(env, userId), attemptSignal),
        workspaceBootstrapper: !native ? workspaceBootstrapper : {
          async bootstrap({ runId: requestedRunId, repositoryContext }) {
            if (requestedRunId !== runId || repositoryContext.owner?.toLowerCase() !== repoOwner ||
              repositoryContext.repo?.toLowerCase() !== repoName || repositoryContext.branch !== selected.branch ||
              repositoryContext.baseUrl !== selected.baseUrl) return { status: "invalid-context" };
            return verifySignedBase();
          },
        },
        approvalGrants: new BrainApprovalGrantReader(env),
        gitSnapshots: nativeSnapshots ?? gitSnapshots,
        prepareWorkspaceOnFirstTool,
        ownsNativeCommands: native,
        workspaceChecks,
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
        ...(prepared || ordinaryBuild ? {
          bootstrapInterruption: {
            attemptSignal,
            settle: store => settleBuildStop(store, "Build stopped during checkout verification."),
          },
        } : {}),
        prepareMutationCapture: async (store) => {
          if (artifacts) {
            if (!issued.restoreWorkspaceProgress && !buildGuard) return;
            try {
              if (buildGuard) await buildGuard.assertActive();
              if (issued.restoreWorkspaceProgress) {
                if (ordinaryBuild && (!reservation || !attemptSignal))
                  throw new Error("Build restore authority unavailable");
                // Prepared progress was applied before merging the environment.
                // Verify the resulting tree without authorizing another apply.
                if (restorePreparedBuild) {
                  if (!prepared?.verifyReady || !prepared.inspectRestoredBuild)
                    throw new Error("Prepared restore authority unavailable");
                  await prepared.verifyReady();
                }
                await issued.restoreWorkspaceProgress(buildGuard?.assertCanDispatch ?? assertCanDispatch,
                  ordinaryBuild && reservation && attemptSignal ? { proof: reservation, signal: attemptSignal } : prepared?.inspectRestoredBuild);
                assertCanDispatch();
                if (buildGuard) await buildGuard.assertActive();
              }
            } catch (error) {
              if (!store) throw error;
              return settlePreparationFailure(error, store);
            }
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
      captureFailure: ordinaryBuild && gitClient ? async store => {
        const proof = reservation;
        const guard = buildGuard;
        if (!proof || !guard) throw new Error("Original Build reservation unavailable");
        await guard.assertActive();
        await retainFailedWorkspace(env, store, { userId, sessionId, runId, checkout,
          baseCommitSha: issued.authorizedCommitId }, async () => {
          await guard.assertActive();
          const capture = await gitClient.captureFailedBuild(checkout, issued.authorizedCommitId, proof, attemptSignal);
          await guard.assertActive();
          return capture;
        });
      } : undefined,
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
