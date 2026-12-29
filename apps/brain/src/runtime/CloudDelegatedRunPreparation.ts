import { SecureHarnessExecutionPort, assertHostCapability } from "./SecureHarnessExecutionPort";
import { readRunHarnessAdmission } from "./RunHarnessAdmission";
import {
  HarnessSelectionSchema,
  ProductModeSchema,
  RunSchema,
  TurnSchema,
  WorkerIdSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import type { DelegatedRunPreparationPort } from "./DelegatedRunExecution";
import type { Env } from "../types/ai";
import { DomainError } from "../domain/errors";
import { withTranscriptRepository } from "../services/sessions/TranscriptPersistenceFactory";
import { withRunRepository } from "../services/runs/RunPersistenceFactory";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { TaskCheckoutIssuer } from "./task-workspaces/TaskCheckoutIssuer";
import { TaskCheckoutExecutionOrchestrator } from "./task-workspaces/TaskCheckoutExecutionOrchestrator";
import { TaskCheckoutRunLifecycle } from "./task-workspaces/TaskCheckoutRunLifecycle";
import { SecureGitArtifactClient } from "../services/edit-artifacts/SecureGitArtifactClient";
import { SecureRuntimeGitSnapshotPort } from "../services/edit-artifacts/SecureRuntimeGitSnapshotPort";
import { CanonicalRuntimeTurnArtifactPort } from "../services/edit-artifacts/CanonicalRuntimeTurnArtifactPort";
import { WorkspaceBootstrapService } from "./services/WorkspaceBootstrapService";
import { ExecutionService } from "../services/ExecutionService";
import type { HarnessAdmissionPrincipal } from "./CloudHarnessAdmissionPorts";
import { composeHostedHarnessAdmission } from "../services/harness/HostedHarnessAdmissionComposition";

/** The Worker coordinates account verification, durable binding and host execution.
 * The connection service, repository and execution host own those operations. */
export class CloudDelegatedRunPreparation implements DelegatedRunPreparationPort {
  constructor(
    private readonly env: Env,
    private readonly lifecycleEvents: import("@repo/persistence").LifecycleEventStore,
    private readonly accountAuthority?: import("./CloudHarnessAdmissionPorts").HarnessAdmissionAccountPort,
  ) {}

  async prepare({
    payload,
    claimId,
    onClaim,
    beforeCheckout, assertNotStopped, failureCleanup,
  }: Parameters<DelegatedRunPreparationPort["prepare"]>[0]): ReturnType<
    DelegatedRunPreparationPort["prepare"]
  > {
    const clientCapture = payload.input.harnessSelection,
      identity = payload.identity;
    if (
      !clientCapture?.selection ||
      !identity ||
      !payload.userId ||
      !payload.workspaceId ||
      !payload.input.repositoryContext
    )
      throw failure(
        "HARNESS_SELECTION_REQUIRED",
        "Delegated execution requires an owned saved conversation and repository selection",
        payload.correlationId,
      );
    const principal: HarnessAdmissionPrincipal = {
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      sessionId: payload.sessionId,
      threadId: identity.threadId,
      turnId: identity.turnId,
      runAttemptId: identity.runAttemptId,
      runId: payload.runId,
      environmentId: clientCapture.environmentId,
    };
    const runtime = new SecureHarnessExecutionPort(this.env, {
      userId: principal.userId,
      workspaceId: principal.workspaceId,
      sessionId: principal.sessionId,
      runId: principal.runId,
      threadId: principal.threadId,
      turnId: principal.turnId,
      runAttemptId: principal.runAttemptId,
    });
    const productMode = ProductModeSchema.parse(
      payload.input.metadata?.permissionPolicy?.productMode ?? "ask_always",
    );
    // This is the real confinement owner, before any selected provider secret read.
    const policy = assertHostCapability(
      await runtime.capability(productMode, clientCapture),
      productMode,
      payload.correlationId,
    );
    const session = await withTranscriptRepository(
      this.env,
      repository => repository.findSessionScope(principal.userId, { sessionId: principal.sessionId }),
    );
    if (
      !session ||
      session.userId !== principal.userId ||
      session.workspaceId !== principal.workspaceId ||
      session.threadId !== principal.threadId ||
      !session.repository ||
      session.repository.toLowerCase() !==
        `${payload.input.repositoryContext.owner}/${payload.input.repositoryContext.repo}`.toLowerCase()
    )
      throw failure(
        "HARNESS_SCOPE_CONFLICT",
        "Saved conversation ownership or canonical thread identity does not match",
        payload.correlationId,
      );
    const { accounts, bindings } = composeHostedHarnessAdmission(this.env, this.accountAuthority);
    const admission = await withTurnAdmissionRepository(
      this.env,
      (repository) => repository.getByTurnId(principal.turnId),
    );
    const savedRun = await withRunRepository(this.env, (repository) =>
      repository.getRun(principal.runId, principal.userId),
    );
    if (
      !admission ||
      admission.state !== "admitted" ||
      admission.userId !== principal.userId ||
      admission.workspaceId !== principal.workspaceId ||
      admission.sessionId !== principal.sessionId ||
      admission.threadId !== principal.threadId ||
      admission.runAttemptId !== principal.runAttemptId ||
      admission.runId !== principal.runId ||
      !savedRun
    )
      throw failure(
        "HARNESS_ADMISSION_CONFLICT",
        "Canonical prompt admission does not match harness execution",
        payload.correlationId,
      );
    if (!admission.requestFingerprint)
      throw failure(
        "HARNESS_ADMISSION_CONFLICT",
        "Canonical admission has no immutable request fingerprint",
        payload.correlationId,
      );
    const requested = await readRunHarnessAdmission(this.env, payload);
    if (!requested?.selection)
      throw failure(
        "HARNESS_ADMISSION_CONFLICT",
        "Durable admission is not delegated",
        payload.correlationId,
      );
    const existing = await bindings.lookupImmutable(
      principal,
      requested,
      admission.requestFingerprint,
    );
    if (existing)
      throw failure(
        "TURN_EXECUTION_RECOVERY_REQUIRED",
        "This exact admission already has an immutable binding; use its explicit recovery path",
        payload.correlationId,
      );
    const facts = await accounts.resolveForAdmission(principal, requested);
    if (
      facts.authOwnerGeneration !== admission.harnessAdmissionReceipt?.authOwnerGeneration ||
      facts.harness !== requested.selection.harness ||
      facts.instanceId !== requested.selection.instanceId ||
      facts.connectionId !== requested.selection.connectionId ||
      facts.modelId !== requested.selection.modelId
    )
      throw failure(
        "HARNESS_SELECTION_CONFLICT",
        "Selected account/model differs from the owned selection revision",
        payload.correlationId,
      );
    if (!this.env.EDIT_ARTIFACTS)
      throw failure(
        "RUNTIME_ARTIFACT_STORE_UNAVAILABLE",
        "Immutable artifact storage is unavailable",
        payload.correlationId,
      );
    assertNotStopped();
    beforeCheckout();
    const issued = await new TaskCheckoutIssuer(this.env).issueAdmitted(payload, {
      beforeNewCheckout: async () => assertNotStopped,
      failureCleanup,
      beforeSessionAcquire: async ({ snapshot }) => ({
        version: 1, domain: "delegated_harness",
        scope: {
          userId: principal.userId, brainSessionId: principal.sessionId, workspaceId: principal.workspaceId,
          threadId: principal.threadId, turnId: principal.turnId, runAttemptId: principal.runAttemptId, runId: principal.runId,
        },
        delegatedRouteDigest: await digest(JSON.stringify({ principal, requested, facts, policy, snapshotId: snapshot.snapshotId })),
      }),
      resumeSnapshot: payload.resumeSnapshotRef,
    });
    runtime.bindExecutionSession(issued.executionSession);
    const checkouts = new TaskCheckoutExecutionOrchestrator(this.env);
    const checkout = issued.checkout;
    const lifecycle = new TaskCheckoutRunLifecycle(
      checkout.checkoutId,
      checkouts,
      issued.executionSession,
    );
    let claimOwned = false;
    try {
      const currentPolicy = assertHostCapability(
        await runtime.capability(productMode, requested),
        productMode,
        payload.correlationId,
      );
      if (currentPolicy.policyId !== policy.policyId || currentPolicy.policyRevision !== policy.policyRevision)
        throw failure("cloud_harness_policy_changed", "The host policy changed before launch", payload.correlationId);
      const {
        providerId: accountProviderId,
        capabilities,
        ...bindingFacts
      } = facts;
      const selection = HarnessSelectionSchema.parse({
        ...bindingFacts,
        userId: userIdFromExternalId(principal.userId),
        workspaceId: workspaceIdFromExternalId(principal.workspaceId),
        environmentId: principal.environmentId,
        selectionRevision: requested.selectionRevision,
        workspaceGrantId: checkout.snapshotId,
        threadId: principal.threadId,
        runId: principal.runId,
        turnId: principal.turnId,
        runAttemptId: principal.runAttemptId,
        policyId: policy.policyId,
        policyRevision: policy.policyRevision,
      });
      const claimed = await bindings.freezeAndClaim({
        principal,
        selection,
        claimId,
        expectedSelection: requested,
        admissionFingerprint: admission.requestFingerprint,
      });
      if (claimed !== "claimed")
        throw failure(
          "TURN_EXECUTION_RECOVERY_REQUIRED",
          "The admitted attempt already has an execution claim; no prompt will be resent",
          payload.correlationId,
        );
      claimOwned = true;
      await onClaim();
      const active = await checkouts.claimForExecution(
        {
          workspaceId: principal.workspaceId,
          threadId: principal.threadId,
          turnId: principal.turnId,
          runAttemptId: principal.runAttemptId,
        },
        payload.correlationId,
      );
      if (
        active.checkoutId !== checkout.checkoutId ||
        active.leaseId !== checkout.leaseId ||
        active.generation !== checkout.generation
      )
        throw failure(
          "HARNESS_CHECKOUT_CHANGED",
          "Canonical checkout changed during claim",
          payload.correlationId,
        );
      const assertActive = async () => {
        await accounts.assertForAttempt(principal, selection);
        await bindings.assertActive(principal, selection);
        const current = await checkouts.resolveActiveCheckout(
          {
            workspaceId: principal.workspaceId,
            threadId: principal.threadId,
            turnId: principal.turnId,
            runAttemptId: principal.runAttemptId,
          },
          payload.correlationId,
        );
        const lease = await issued.executionSession.acquire();
        if (
          current.checkoutId !== checkout.checkoutId ||
          current.leaseId !== checkout.leaseId ||
          current.generation !== checkout.generation ||
          lease.lease.leaseId !== checkout.leaseId ||
          lease.lease.generation !== checkout.generation ||
          lease.lease.sandboxId !== checkout.sandboxId
        )
          throw failure(
            "HARNESS_LEASE_CHANGED",
            "Frozen checkout lease/generation changed",
            payload.correlationId,
          );
      };
      await assertActive();
      lifecycle.beginRuntimeExecution({
        turnId: principal.turnId,
        runAttemptId: principal.runAttemptId,
      });
      const bootstrap = WorkspaceBootstrapService.fromEnv(
        this.env,
        principal.sessionId,
        principal.runId,
        principal.userId,
        issued.workspaceScope,
        new ExecutionService(
          this.env,
          principal.sessionId,
          principal.runId,
          principal.userId,
          issued.workspaceScope,
          issued.executionSession,
        ),
        {
          authorizedCommitId: issued.authorizedCommitId,
          workingBranch: checkout.workingBranch,
        },
      );
      const bootstrapped = await bootstrap.bootstrap({
        runId: principal.runId,
        repositoryContext: payload.input.repositoryContext,
        mode: payload.input.mode === "plan" ? "read_only" : "mutation",
      });
      if (bootstrapped.status !== "ready")
        throw failure(
          "HARNESS_WORKSPACE_BOOTSTRAP_FAILED",
          "Canonical pinned workspace bootstrap did not complete",
          payload.correlationId,
        );
      await issued.restoreWorkspaceProgress?.();
      const now = savedRun.createdAt;
      const workerId = WorkerIdSchema.parse(
        `worker_${(await digest(checkout.sandboxId)).slice(0, 48)}`,
      );
      const run = RunSchema.parse({
        id: principal.runId,
        threadId: principal.threadId,
        userId: selection.userId,
        workspaceId: selection.workspaceId,
        status: "running",
        mode: payload.input.mode === "plan" ? "plan" : "auto_edit",
        providerId: accountProviderId,
        modelId: selection.modelId,
        workerId,
        permissionProfileId: policy.policyId,
        harnessSelection: requested,
        executionCapability: "repository",
        startedAt: savedRun.startedAt ?? now,
        completedAt: null,
        createdAt: now,
        updatedAt: savedRun.updatedAt,
        lastEventSequence: 0,
      });
      const turn = TurnSchema.parse({
        id: principal.turnId,
        threadId: principal.threadId,
        runId: principal.runId,
        parentTurnId: identity.revisionOfTurnId ?? null,
        status: "queued",
        startedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
        lastEventSequence: 0,
      });
      const git = new SecureRuntimeGitSnapshotPort(
        new SecureGitArtifactClient(
          this.env,
          principal.sessionId,
          principal.runId,
          issued.workspaceScope,
          issued.executionSession,
        ),
        {
          bucket: this.env.EDIT_ARTIFACTS,
          userId: run.userId,
          workspaceId: run.workspaceId,
          threadId: run.threadId,
          sourceRunId: run.id,
          sourceTurnId: turn.id,
          sourceRunAttemptId: principal.runAttemptId,
          baseSnapshotId: checkout.snapshotId,
          baseCommitSha: issued.authorizedCommitId,
        },
      );
      const base =
        payload.input.repositoryContext.baseUrl ?? "https://github.com";
      const manifest = {
        runId: run.id,
        workspaceId: run.workspaceId,
        repoOwner: payload.input.repositoryContext.owner!,
        repoName: payload.input.repositoryContext.repo!,
        repoUrl: `${base}/${payload.input.repositoryContext.owner}/${payload.input.repositoryContext.repo}`,
        baseBranch: payload.input.repositoryContext.branch ?? "dev",
        workingBranch: checkout.workingBranch,
        baseSha: issued.authorizedCommitId,
        headSha: issued.authorizedCommitId,
        executionLocation: "cloud_sandbox" as const,
        workerId,
        filesystemRoot: checkout.filesystemRoot,
        artifactNamespace: `task-checkouts/${checkout.checkoutId}`,
        permissionProfileId: policy.policyId,
        state: "ready" as const,
        lastError: null,
        createdAt: checkout.createdAt,
        updatedAt: checkout.createdAt,
      };
      type Observations = import("@repo/runtime-kernel").HarnessObservationCommitPort;
      let observations: Observations | undefined;
      const requireObservations = () => {
        if (!observations) throw new Error("Harness session has no committed observation owner");
        return observations;
      };
      const port = runtime;
      const initialLease = (await issued.executionSession.acquire()).lease;
      if (!initialLease.executionDomainDigest)
        throw new Error("Delegated checkout domain unavailable");
      port.pinAttempt({
        selection, filesystemRoot: checkout.filesystemRoot,
        headSha: issued.authorizedCommitId, leaseId: checkout.leaseId,
        sandboxId: checkout.sandboxId, generation: checkout.generation,
        executionDomainDigest: initialLease.executionDomainDigest,
        assertActive,
      });
      const open = port.open.bind(port);
      const harness = {
        open: async (input: Parameters<typeof open>[0]) => {
          await assertActive();
          const attached = await open(input);
          await assertActive();
          await bindings.attach({ principal, selection, session: attached });
          const { events } = await this.lifecycleEvents.replay({ turnId: principal.turnId, afterSequence: null, limit: 1 });
          const start = events[0];
          const { lease } = await issued.executionSession.acquire();
          if (start?.type !== "turn.started" || start.runAttemptId !== principal.runAttemptId ||
              start.producer.id !== "brain-delegated-run" ||
              !lease.executionDomainDigest || lease.executionDomainDigest !== initialLease.executionDomainDigest)
            throw new Error("Missing delegated execution identity");
          observations = bindings.observationsForAttempt(principal, selection, {
            claimId, checkoutId: checkout.checkoutId, snapshotId: checkout.snapshotId, filesystemRoot: checkout.filesystemRoot,
            secureSessionId: checkout.secureSessionId, leaseId: checkout.leaseId, sandboxId: checkout.sandboxId,
            generation: checkout.generation, executionDomainDigest: lease.executionDomainDigest,
            startEventId: start.eventId, producerId: start.producer.id,
            attachment: { instanceId: attached.instanceId, externalSessionId: attached.externalSessionId,
              processGeneration: attached.processGeneration, authOwnerGeneration: selection.authOwnerGeneration },
          });
          return attached;
        },
        execute: port.execute.bind(port),
        observeExisting: port.observeExisting.bind(port),
        control: port.control.bind(port),
        awaitQuiescence: port.awaitQuiescence.bind(port),
      };
      return {
        start: {
          run,
          turn,
          runAttemptId: principal.runAttemptId,
          continuationOfTurnId: identity.continuationOfTurnId,
          originalPromptId: identity.originalPromptId,
          execution: {
            kind: "delegated" as const,
            selection,
            leaseId: checkout.leaseId,
            prompt: payload.input.prompt,
            resumeSession: null,
          },
        },
        dependencies: {
          gitSnapshots: git,
          turnArtifacts: new CanonicalRuntimeTurnArtifactPort(this.env, {
            run,
            turnId: turn.id,
            runAttemptId: principal.runAttemptId,
            userId: principal.userId,
            workspaceId: principal.workspaceId,
            sessionId: principal.sessionId,
            issued,
            repoOwner: manifest.repoOwner,
            repoName: manifest.repoName,
            repoUrl: manifest.repoUrl,
          }),
          workspaceManifests: {
            getLatestByRunId: async (runId: typeof run.id) => {
              if (runId !== run.id) return null;
              await assertActive();
              return manifest;
            },
          },
          delegated: {
            harness,
            observations: {
              lookup: observation => requireObservations().lookup(observation),
              commit: input => requireObservations().commit(input),
              recover: session => requireObservations().recover(session),
              claimReply: origin => requireObservations().claimReply(origin),
            },
            capabilities,
            assertActive,
          },
        },
        checkoutLifecycle: lifecycle,
      };
    } catch (error) {
      if (!claimOwned) throw error;
      try {
        await lifecycle.settle({
          status: "failed",
          failureCode: "HARNESS_PREPARATION_FAILED",
        });
      } finally {
        await lifecycle.release();
      }
      throw error;
    }
  }
}

function failure(
  code: string,
  message: string,
  correlationId: string,
): DomainError {
  return new DomainError(code, message, 409, false, correlationId);
}
async function digest(text: string): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
  ]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
