import { bindWorkerAdmission } from "@legioncode/execution-engine/runtime/engine/NativeWorkerPreflight";
import { bindHostedWorkerStore } from "@legioncode/execution-engine/runtime/engine/NativeAgentSession";
import { hostedWorkerStore, type HostedWorkerClaim } from "./HostedWorkerStore";
import { personalSkills } from "../services/workspaces/PersonalSkills";
import { loadPersonalSkills, personalInstructions } from "@repo/platform-protocol/skills";
import { HostedWorkerLeases } from "./task-workspaces/HostedWorkerLeases";
import { nativePreparedArchive } from "./task-workspaces/NativeCheckoutBootstrap";
import { cloudSkillContext } from "./CloudSkillContext";
import { onboardingContext, describeCloudCheckout, prepareCloudCheckout, resolvePinnedCloudCheckout, type CloudCheckoutPhase } from "./task-workspaces/CloudCheckout";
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
import { SecureGitArtifactClient } from "../services/edit-artifacts/SecureGitArtifactClient";
import { createEditArtifactCoordinator } from "../services/edit-artifacts/EditArtifactCaptureService";
import { CanonicalRuntimeTurnArtifactPort } from "../services/edit-artifacts/CanonicalRuntimeTurnArtifactPort";
import { SecureRuntimeGitSnapshotPort, SecureNativeRuntimeGitSnapshotPort } from "../services/edit-artifacts/SecureRuntimeGitSnapshotPort";
import { BrainApprovalGrantReader } from "../services/lifecycle/BrainApprovalGrantReader";
import { ProductionHookOrchestrator } from "../services/hooks/ProductionHookOrchestrator";
import { buildRuntimeDependencies } from "./factories/ExecutionGatewayFactory";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import { TaskCheckoutIssuer } from "./task-workspaces/TaskCheckoutIssuer";
import { TaskCheckoutExecutionOrchestrator } from "./task-workspaces/TaskCheckoutExecutionOrchestrator";
import { checkoutFailure, TaskCheckoutRunLifecycle } from "./task-workspaces/TaskCheckoutRunLifecycle";
import type { NativePreparationCleanupReceipt } from "./RetainedNativeAttempt";
import { resolveSecureCloudCapabilities } from "../services/secure-execution/SecureExecutionSessionClient";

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
  admission: Pick<TurnAdmissionRecord, "clientMessageId" | "originalPromptId">,
  nativeCredentials?: NativeProviderCredentialContext,
  failureCleanup?: (receipt: NativePreparationCleanupReceipt) => void,
  assertCanStartCheckout?: () => void,
  attemptSignal?: AbortSignal,
  onPhase?: (phase: PreparationPhase) => void,
  workerClaim?: HostedWorkerClaim,
): Promise<RuntimeExecutionResources> {
  let exposurePossible = false;
  try {
    const reportSender = cloudReportSender(admission.clientMessageId) ?? cloudReportSender(admission.originalPromptId ?? "");
    return await prepareOwnedRuntimeResources(ctx, env, payload, nativeCredentials, {
      expose: () => { exposurePossible = true; }, closed: receipt => failureCleanup?.(receipt),
    }, assertCanStartCheckout, attemptSignal, onPhase, reportSender, workerClaim);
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
  reportSender?: string | null,
  workerClaim?: HostedWorkerClaim,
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
  const binding = parseNativeProviderBindingForAdmission(nativeCredentials.binding, expectedScope);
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
  const turnSkills = async () => {
    if (reportSender) return;
    const { prompt, mode } = payload.input;
    const documents = await loadPersonalSkills(prompt, name => personalSkills(env, userId, { action: "read", name }));
    return [cloudSkillContext(prompt), personalInstructions(prompt, documents, mode)].filter(Boolean).join("\n\n") || undefined;
  };
  const conversationOnly = async (): Promise<RuntimeExecutionResources> => ({
    ...buildRuntimeDependencies(ctx, env, payload, {
      strict: true,
      issuedTaskCheckout: null,
      nativeProviderCredentials: nativeCredentials,
    }),
    workspace: null,
    cloudContext: await turnSkills(),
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
  assertCanStartCheckout?.();
  const { authority, workspaceChecks } = await resolveSecureCloudCapabilities(env).catch(() => {
    throw new DomainError("NATIVE_PHYSICAL_PREPARATION_UNAVAILABLE",
      "Cloud checkout authorization is unavailable. Verify the secure deployment and retry.", 503, true, payload.correlationId);
  });
  const native = authority === "signed";
  assertCanStartCheckout?.();
  const scope = { userId, sessionId, runId, correlationId: payload.correlationId,
    project: { ...selected, owner: selected.owner, repo: selected.repo } };
  const selection = await resolvePinnedCloudCheckout(env, scope, authority, onPhase);
  assertCanStartCheckout?.();
  ownership.expose();
  onPhase?.("checkout-issue");
  const issuer = new TaskCheckoutIssuer(env);
  const issued = !native ? await issuer.issue(payload, {
    selection,
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
  }) : await issuer.issueAdmitted(payload, {
    selection,
    resumeSnapshot: payload.resumeSnapshotRef,
    failureCleanup: ownership.closed,
    beforeNewCheckout: async () => {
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
  const claimedCheckout = Object.freeze({
    ...issued,
    checkout: Object.freeze({ ...checkout }),
    workspaceScope: Object.freeze({ ...issued.workspaceScope }),
  });
  let permissionsCurrent: () => boolean = () => false;
  const workers = attemptSignal ? new HostedWorkerLeases(env, Object.freeze({
    ...payload, identity: Object.freeze({ ...identity }),
    input: Object.freeze({ ...payload.input, repositoryContext: Object.freeze({ ...selected }) }),
  }), claimedCheckout, issuer, orchestrator, attemptSignal, selection, authority, () => permissionsCurrent()) : undefined;
  const checkoutLifecycle = new TaskCheckoutRunLifecycle(
    checkout.checkoutId,
    orchestrator,
    issued.executionSession,
    workers,
  );
  try {
    onPhase?.("dependencies");
    const dependencies = buildRuntimeDependencies(ctx, env, payload, {
      strict: true,
      issuedTaskCheckout: claimedCheckout,
      openWorker: workers?.openWorker,
      pullRequestRepository: session.repository,
      nativeProviderCredentials: nativeCredentials,
    });
    const gateway = dependencies.runEngineDeps.llmGateway;
    if (gateway) {
      const { runtimeModelId, providerTransport, providerEndpoint, metadata } = payload.input;
      bindWorkerAdmission(gateway, {
        catalog: {
          binding: "hosted",
          route: { providerId: binding.providerId, model: binding.modelId, runtimeModelId, providerTransport, providerEndpoint },
          capabilities: metadata?.modelCapabilities,
        },
        shareParentHistory: metadata?.shareParentHistory === true,
        workerHistory: payload.privateWorkerHistory,
      });
    }
    if (workers) {
      if (!gateway || !workerClaim || !attemptSignal) throw new Error("Hosted worker owner unavailable");
      const store = await hostedWorkerStore(env, binding, workerClaim, payload,
        selection, authority, attemptSignal, workers);
      permissionsCurrent = store.permissionsCurrent;
      bindHostedWorkerStore(gateway, store);
    }
    const bootstrapper = dependencies.runEngineDeps.workspaceBootstrapper;
    // The lease, GitHub grant and immutable revision are already verified. Only
    // fresh development checkouts with observer-only hooks can defer file I/O.
    const deferCheckout = env.ENVIRONMENT === "development" && !native && issued.fresh &&
      payload.input.mode !== "plan" && !issued.restoreWorkspaceProgress;
    const prepare = () => prepareCloudCheckout(env, scope, claimedCheckout,
      bootstrapper, native, selection, onPhase);
    const prepared = deferCheckout ? undefined : await prepare();
    let freshlyCloned = false;
    const prepareWorkspaceOnFirstTool = deferCheckout ? async (signal: AbortSignal) => {
      signal.throwIfAborted();
      assertCanStartCheckout?.();
      const restored = await prepare();
      if (!restored) {
        const result = await bootstrapper?.bootstrap({
          runId, repositoryContext: scope.project, mode: "read_only",
        });
        if (result?.status !== "ready")
          throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE",
            "Could not prepare the pinned checkout. Check repository access and retry.",
            409, false, payload.correlationId);
        // No tools or setup scripts have touched this exact-commit clone.
        freshlyCloned = result.clonedDuringBootstrap === true;
      }
      signal.throwIfAborted();
      assertCanStartCheckout?.();
    } : undefined;
    // Plan and Explore skip the engine's Build initialization. Signed leases
    // and published snapshots already have a checkout, default workspaces do not.
    if (payload.input.mode === "plan" && !native && !selection.snapshot) {
      assertCanStartCheckout?.();
      onPhase?.("environment-bootstrap");
      const ready = await bootstrapper?.bootstrap({
        runId, repositoryContext: scope.project, mode: "read_only",
      });
      if (ready?.status !== "ready") {
        throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE",
          "Could not prepare the repository for read-only inspection. Check project access and retry.",
          409, false, payload.correlationId);
      }
    }
    assertCanStartCheckout?.();
    onPhase?.("artifacts");
    const repoOwner = selected.owner.toLowerCase();
    const repoName = selected.repo.toLowerCase();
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
      () => freshlyCloned ? {
        headSha: issued.authorizedCommitId,
        treeId: issued.checkout.startTreeId,
      } : undefined,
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
      cloudContext: [
        native
          ? "This verified Cloud checkout supports permitted shell commands in an isolated namespace with private loopback only. Runtime network, environment secrets, desktop and SSH are unavailable. Use installed dependencies and report blocked operations."
          : workspaceChecks
          ? "Bash runs each check on a fresh offline copy of the current edited files with setup dependencies. No Git metadata or credentials are copied. Use file tools for lasting edits and Git tools for status. Build outputs disappear after each command."
          : "This Cloud checkout has no authorized shell. Explicitly report unavailable command execution or verification if requested. Do not claim a build passed without tool evidence.",
        deferCheckout ? describeCloudCheckout(scope, issued, selection) : prepared?.context,
        onboardingContext(selection, payload.input.prompt) ?? await turnSkills(),
      ].filter(Boolean).join("\n"),
      drainProviderRequests: dependencies.drainProviderRequests,
      runEngineDeps: {
        ...dependencies.runEngineDeps,
        workspaceBootstrapper: !native ? prepared?.bootstrapper ?? dependencies.runEngineDeps.workspaceBootstrapper : {
          async bootstrap({ runId: requestedRunId, repositoryContext }) {
            if (requestedRunId !== runId || repositoryContext.owner?.toLowerCase() !== repoOwner ||
              repositoryContext.repo?.toLowerCase() !== repoName || repositoryContext.branch !== selected.branch ||
              repositoryContext.baseUrl !== selected.baseUrl) return { status: "invalid-context" };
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
              if (original.expiresAt <= now || typeof leaseExpiry !== "number" || leaseExpiry <= now ||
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
            return { status: "ready" };
          },
        },
        approvalGrants: new BrainApprovalGrantReader(env),
        gitSnapshots: snapshots,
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
        prepareMutationCapture: async () => {
          if (artifacts) {
            await issued.restoreWorkspaceProgress?.();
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
    const failures: unknown[] = [];
    try {
      await checkoutLifecycle.settle({
        status: "failed",
        failureCode: "RUN_PIPELINE_FAILED",
      });
    } catch (settlement) {
      failures.push(settlement);
    }
    try {
      await checkoutLifecycle.release();
    } catch (release) {
      failures.push(release);
    }
    // A void secure release can include a missing-session response. Without
    // an exact physical closure receipt, failed exposed preparation stays unknown.
    throw checkoutFailure(error, ...failures);
  }
}
