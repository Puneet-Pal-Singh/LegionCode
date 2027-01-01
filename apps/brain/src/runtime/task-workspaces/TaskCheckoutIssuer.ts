import type { CloudCheckoutPin } from "./CloudCheckout";
import { toPersistedReference, validateNativeOriginalSessionReference } from "../../services/secure-execution/SecureExecutionSessionClient";
import { nativeCheckoutBootstrapIntent, bootstrapNativeCheckoutBeforeReady } from "./NativeCheckoutBootstrap";
import type { NativeCheckoutBootstrapIntent } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import {
  snapshotExecutionDomain,
  serializeExecutionDomain,
  executionDomainDigest,
  type ServerExecutionDomainBinding,
} from "@repo/worker-protocol/private/execution-domain";
import type { JsonValue } from "@repo/shared-types";
import {
  PostgresTaskWorkspaceRepository,
  type TaskWorkspaceRepository,
  type TaskCheckoutIssuanceRepository,
  type TaskCheckoutIssuanceReservation,
} from "@repo/persistence";
import {
  TaskCheckoutSchema,
  RunAttemptIdSchema,
  createTaskCheckoutId,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type TaskCheckout,
  type WorkspaceSnapshot,
} from "@repo/platform-protocol";
import type { ExecuteRunPayload } from "../parsing/ExecuteRunPayloadSchema";
import type { NativePreparationCleanupReceipt } from "../RetainedNativeAttempt";
import {
  toSecureExecutionWorkspaceScope,
  type SecureExecutionWorkspaceScope,
} from "../RuntimeWorkspaceScope";
import {
  SecureExecutionSessionClient,
  canonicalTaskCheckoutRoot,
  type PersistedSecureExecutionSessionReference,
  type SecureExecutionSessionHandle,
  type SecureExecutionSessionPort,
} from "../../services/secure-execution/SecureExecutionSessionClient";
import { SecureGitArtifactClient } from "../../services/edit-artifacts/SecureGitArtifactClient";
import { DomainError } from "../../domain/errors";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../../services/persistence/BrainPersistenceRepositoryFactory";
import {
  AuthorizedWorkspaceSnapshotCaptureService,
  type WorkspaceSnapshotCapturePort,
} from "./AuthorizedWorkspaceSnapshotCaptureService";
import {
  TaskCheckoutBoundExecutionSession,
  TaskCheckoutLeaseCoordinator,
} from "./TaskCheckoutLeaseCoordinator";
import {
  ResumeWorkspaceSnapshotRefSchema,
  ResumeWorkspaceSnapshotStore,
  type ResumeWorkspaceSnapshotRef,
} from "./ResumeWorkspaceSnapshotStore";

export interface IssuedTaskCheckout {
  /** Only a newly issued checkout without restored progress may start empty. */
  readonly fresh?: true;
  readonly checkout: TaskCheckout;
  readonly authorizedCommitId: string;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
  readonly executionSession: SecureExecutionSessionPort;
  /** Called after the canonical pinned repository bootstrap and before model work. */
  readonly restoreWorkspaceProgress?: () => Promise<void>;
}

export type SecureExecutionSessionFactory = (input: {
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
  readonly persistedReference?: PersistedSecureExecutionSessionReference;
  readonly executionDomain?: ServerExecutionDomainBinding;
  readonly nativeCheckoutIntent?: NativeCheckoutBootstrapIntent;
  readonly requireRetirement?: boolean;
  readonly assertWorkerStart?: () => void;
}) => SecureExecutionSessionPort;

export interface BeforeTaskCheckoutSessionAcquireInput {
  readonly checkoutId: TaskCheckout["checkoutId"];
  readonly snapshot: WorkspaceSnapshot;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
}
export type BeforeTaskCheckoutSessionAcquire = (
  input: BeforeTaskCheckoutSessionAcquireInput,
) => Promise<ServerExecutionDomainBinding>;
/** Returns the original claim's synchronous fence for the reservation boundary. */
type BeforeNewTaskCheckout = () => Promise<(() => void) | undefined>;

interface TaskCheckoutCommonIssueOptions {
  /** Server-owned frozen selection, never derived from a provider or request body. */
  readonly selection?: CloudCheckoutPin;
  readonly resumeSnapshot?: ResumeWorkspaceSnapshotRef;
  readonly failureCleanup?: (receipt: NativePreparationCleanupReceipt) => void;
}
export interface TaskCheckoutIssueOptions extends TaskCheckoutCommonIssueOptions {
  readonly beforeSessionAcquire?: never;
  readonly beforeNewCheckout?: never;
}
export interface AdmittedTaskCheckoutIssueOptions
  extends TaskCheckoutCommonIssueOptions {
  readonly beforeSessionAcquire: BeforeTaskCheckoutSessionAcquire;
  readonly beforeNewCheckout?: BeforeNewTaskCheckout;
}
type CheckoutIssuanceMode =
  | { readonly kind: "legacy" }
  | { readonly kind: "workspace-worker"; readonly workerParent: TaskCheckout; readonly beforeNewCheckout: BeforeNewTaskCheckout;
      readonly workerRetired: () => void }
  | {
      readonly kind: "admitted";
      readonly workerParent?: TaskCheckout;
      readonly workerRetired?: () => void;
      readonly beforeSessionAcquire: BeforeTaskCheckoutSessionAcquire | undefined;
      readonly beforeNewCheckout: BeforeNewTaskCheckout | undefined;
    };

export class TaskCheckoutIssuer {
  constructor(
    private readonly env: Env,
    private readonly capture: WorkspaceSnapshotCapturePort = new AuthorizedWorkspaceSnapshotCaptureService(
      env,
    ),
    private readonly repositoryOverride?: TaskWorkspaceRepository,
    private readonly sessionFactory: SecureExecutionSessionFactory = (
      input,
    ) => {
      return new SecureExecutionSessionClient(
        env,
        input.sessionId,
        input.runId,
        input.workspaceScope,
        input.persistedReference,
        input.executionDomain,
        input.nativeCheckoutIntent,
        input.requireRetirement,
        input.assertWorkerStart,
      );
    },
  ) {}

  /** Established Native construction; never upgrades persisted custody. */
  issue(
    payload: ExecuteRunPayload,
    options?: TaskCheckoutIssueOptions,
  ): Promise<IssuedTaskCheckout> {
    return this.issueSelected(payload, options, { kind: "legacy" });
  }

  /** Explicit opt-in to the existing one-shot, server-admitted issuance owner. */
  issueAdmitted(
    payload: ExecuteRunPayload,
    options: AdmittedTaskCheckoutIssueOptions,
  ): Promise<IssuedTaskCheckout> {
    return this.issueSelected(payload, options, {
      kind: "admitted",
      beforeSessionAcquire: options?.beforeSessionAcquire,
      beforeNewCheckout: options?.beforeNewCheckout,
    });
  }

  /** A worker never resumes, recaptures a moving branch, or inherits progress. */
  issueWorker(
    payload: ExecuteRunPayload,
    parent: TaskCheckout,
    workerAttempt: TaskCheckout["runAttemptId"],
    options: {
      selection: CloudCheckoutPin;
      failureCleanup?: TaskCheckoutCommonIssueOptions["failureCleanup"];
      workerRetired: () => void;
      beforeNewCheckout: BeforeNewTaskCheckout;
    } & ({ authority: "signed"; beforeSessionAcquire: BeforeTaskCheckoutSessionAcquire } | { authority: "workspace" }),
  ): Promise<IssuedTaskCheckout> {
    const identity = payload.identity;
    if (!identity || !/^attempt_worker_[a-f0-9]{64}$/u.test(workerAttempt) || parent.status !== "active" || identity.runAttemptId !== parent.runAttemptId ||
        identity.threadId !== parent.threadId || identity.turnId !== parent.turnId ||
        workspaceIdFromExternalId(identity.workspaceId) !== parent.workspaceId || workerAttempt === parent.runAttemptId)
      throw new Error("WORKER_PARENT_SCOPE_MISMATCH");
    return this.issueSelected({
      ...payload, identity: { ...identity, runAttemptId: RunAttemptIdSchema.parse(workerAttempt) },
    }, { selection: options.selection, failureCleanup: options.failureCleanup }, options.authority === "workspace" ? {
      kind: "workspace-worker", workerParent: Object.freeze({ ...parent }), beforeNewCheckout: options.beforeNewCheckout,
      workerRetired: options.workerRetired,
    } : {
      kind: "admitted", workerParent: Object.freeze({ ...parent }), workerRetired: options.workerRetired,
      beforeSessionAcquire: options.beforeSessionAcquire, beforeNewCheckout: options.beforeNewCheckout,
    });
  }

  private async issueSelected(
    payload: ExecuteRunPayload,
    options:
      | TaskCheckoutIssueOptions
      | AdmittedTaskCheckoutIssueOptions
      | undefined,
    mode: CheckoutIssuanceMode,
  ): Promise<IssuedTaskCheckout> {
    const failureCleanup = options?.failureCleanup;
    let exposurePossible = false;
    try {
      if (
        (mode.kind === "legacy" && options && ("beforeSessionAcquire" in options || "beforeNewCheckout" in options)) ||
        (mode.kind === "admitted" && typeof mode.beforeSessionAcquire !== "function")
      ) {
        throw new DomainError(
          "TASK_CHECKOUT_DOMAIN_REQUIRED",
          "Marked checkout issuance requires the explicit admitted entry point and its owner callback.",
          428,
          false,
          payload.correlationId,
        );
      }
      // Capture caller-owned identity, selection and continuations synchronously.
      // The lookup and later restore callback must use this same admitted input.
      payload = Object.freeze({
        ...payload,
        identity: payload.identity
          ? Object.freeze({ ...payload.identity })
          : undefined,
        input: Object.freeze({
          ...payload.input,
          repositoryContext: payload.input.repositoryContext
            ? Object.freeze({ ...payload.input.repositoryContext })
            : undefined,
        }),
      });
      options = options
        ? Object.freeze({
            failureCleanup,
            selection: options.selection,
            resumeSnapshot: options.resumeSnapshot
              ? Object.freeze(
                  ResumeWorkspaceSnapshotRefSchema.parse(
                    options.resumeSnapshot,
                  ),
                )
              : undefined,
          })
        : undefined;
      return await this.issueOwned(
        payload,
        options,
        mode,
        () => {
          exposurePossible = true;
        },
        () => {
          exposurePossible = false;
        },
      );
    } catch (error) {
      if (!exposurePossible) failureCleanup?.({ kind: "no_exposure" });
      throw error;
    }
  }

  private async issueOwned(
    payload: ExecuteRunPayload,
    options: TaskCheckoutCommonIssueOptions | undefined,
    mode: CheckoutIssuanceMode,
    expose: () => void,
    noExistingOwnership: () => void,
  ): Promise<IssuedTaskCheckout> {
    const identity = payload.identity;
    const repository = payload.input.repositoryContext;
    if (!identity || !payload.userId || !payload.workspaceId || !repository) {
      throw new DomainError(
        "TASK_CHECKOUT_INPUT_REQUIRED",
        "An authenticated repository workspace is required before isolated cloud execution can start.",
        428,
        false,
        payload.correlationId,
      );
    }
    if (!repository.owner || !repository.repo) {
      throw new DomainError(
        "TASK_CHECKOUT_REPOSITORY_REQUIRED",
        "Select a repository before starting this cloud task.",
        428,
        false,
        payload.correlationId,
      );
    }

    const resumeSnapshot = options?.resumeSnapshot
      ? ResumeWorkspaceSnapshotRefSchema.parse(options.resumeSnapshot)
      : undefined;
    if (resumeSnapshot) this.assertResumeSnapshotScope(payload, resumeSnapshot);

    expose(); // A failed lookup cannot prove an existing checkout is absent.
    const existing = await this.findExistingCheckout(
      identity.runAttemptId,
      payload.correlationId,
    );
    const workerParent = mode.kind === "legacy" ? undefined : mode.workerParent;
    if (existing) {
      if (workerParent) throw new Error("WORKER_ATTEMPT_ALREADY_ISSUED");
      expose(); // Existing physical ownership cannot be inferred clean from a failed resume.
      if (
        resumeSnapshot &&
        (existing.checkout.snapshotId !== resumeSnapshot.baseSnapshotId ||
          existing.snapshot.authorizedCommitId !== resumeSnapshot.baseCommitSha)
      ) {
        throw new DomainError(
          "RESUME_WORKSPACE_BASE_MISMATCH",
          "The persisted checkout does not match the saved workspace progress base.",
          409,
          false,
          payload.correlationId,
        );
      }
      return await this.resumeExisting(
        payload,
        existing.checkout,
        existing.snapshot,
        mode.kind,
        options?.selection,
        resumeSnapshot,
      );
    }

    noExistingOwnership(); // Positive lookup absence, before any new secure acquire.
    const assertCanReserve = mode.kind === "legacy" ? undefined : await mode.beforeNewCheckout?.();
    const owner = workerParent && await this.findExistingCheckout(workerParent.runAttemptId, payload.correlationId);
    if (workerParent && (!owner || owner.checkout.status !== "active" ||
        owner.checkout.checkoutId !== workerParent.checkoutId || owner.checkout.leaseId !== workerParent.leaseId ||
        owner.snapshot.snapshotId !== workerParent.snapshotId || owner.snapshot.authorizedTreeId !== workerParent.startTreeId))
      throw new Error("WORKER_PARENT_UNAVAILABLE");
    if (mode.kind === "workspace-worker") {
      // Never use the workspace issuer for a signed or partially admitted parent.
      const state = await this.withIssuance(repository =>
        repository.getCheckoutExecutionDomainState(mode.workerParent.checkoutId));
      if (state.kind !== "legacy" || options?.selection?.authority === "signed")
        throw new Error("WORKER_PARENT_AUTHORITY_MISMATCH");
    }
    const capturedSnapshot = owner ? owner.snapshot : resumeSnapshot
      ? await this.findResumeBaseSnapshot(payload, resumeSnapshot)
      : await this.capture.capture({
          pin: options?.selection,
          userId: payload.userId,
          workspaceId: payload.workspaceId,
          repository: {
            owner: repository.owner,
            repo: repository.repo,
            branch: repository.branch,
            baseUrl: repository.baseUrl,
          },
          correlationId: payload.correlationId,
        });
    const snapshot: WorkspaceSnapshot = Object.freeze({
      ...capturedSnapshot,
      repository: Object.freeze({ ...capturedSnapshot.repository }),
      provenance: Object.freeze({ ...capturedSnapshot.provenance }),
    });
    const checkoutId = createTaskCheckoutId();
    const filesystemRoot = canonicalTaskCheckoutRoot(checkoutId);
    const workspaceScope = Object.freeze(
      toSecureExecutionWorkspaceScope({
        runId: payload.runId,
        threadId: identity.threadId,
        turnId: identity.turnId,
        runAttemptId: identity.runAttemptId,
        workspaceId: identity.workspaceId,
        root: filesystemRoot,
      }),
    );
    if (
      snapshot.workspaceId !== workspaceScope.workspaceId ||
      snapshot.provenance.kind !== "authorized_repository" ||
      snapshot.provenance.authorizedByUserId !==
        userIdFromExternalId(payload.userId)
    ) {
      throw new DomainError(
        "TASK_CHECKOUT_SCOPE_MISMATCH",
        "The captured snapshot does not belong to this authenticated checkout.",
        409,
        false,
        payload.correlationId,
      );
    }
    const reservation: TaskCheckoutIssuanceReservation | undefined =
      mode.kind === "admitted"
        ? {
            checkoutId,
            snapshotId: snapshot.snapshotId,
            workspaceId: snapshot.workspaceId,
            threadId: identity.threadId,
            turnId: identity.turnId,
            runAttemptId: identity.runAttemptId,
            filesystemRoot,
            gitDir: `${filesystemRoot}/.git`,
            indexFile: `${filesystemRoot}/.git/index`,
            workingBranch: `task/${checkoutId}`,
            startTreeId: snapshot.authorizedTreeId,
            createdAt: new Date().toISOString(),
            issuanceToken: crypto.randomUUID(),
            ...(workerParent ? { workerParent } : {}),
          }
        : undefined;
    assertCanReserve?.();
    if (!reservation) expose();
    let reservationDispatched = false;
    let readyDispatched = false;
    let executionSession: SecureExecutionSessionPort | undefined;
    try {
      let executionDomain: ServerExecutionDomainBinding | undefined;
      let digest: string | undefined;
      if (reservation && mode.kind === "admitted") {
        await this.withIssuance((repository) => {
          // The repository connection may have yielded after the initial Stop check.
          assertCanReserve?.();
          expose();
          reservationDispatched = true;
          return repository.reserveIssuance(snapshot, reservation);
        });
        // Only an acknowledged unique reservation excludes competing ownership.
        // No worker session can exist until we reach the session factory.
        if (workerParent) noExistingOwnership();
        await this.withIssuance((repository) =>
          repository.beginIssuanceCallback(checkoutId, reservation.issuanceToken),
        );
        // The durable callback-start fence is one-shot. No catch/reopen path calls it again.
        executionDomain = this.validateExecutionDomain(
          await mode.beforeSessionAcquire!({ checkoutId, snapshot, workspaceScope }),
          payload,
          snapshot,
          workspaceScope,
        );
        digest = await executionDomainDigest(executionDomain);
        const frozenDomain = executionDomain;
        const frozenDigest = digest;
        await this.withIssuance((repository) =>
          repository.freezeIssuanceDomain(checkoutId, reservation.issuanceToken, {
            value: JSON.parse(
              serializeExecutionDomain(frozenDomain),
            ) as JsonValue,
            digest: frozenDigest,
          }),
        );
      }
      const bootstrapIntent = executionDomain?.domain === "legioncode_native"
        ? nativeCheckoutBootstrapIntent(snapshot, checkoutId, filesystemRoot, options?.selection?.snapshot) : undefined;
      if (workerParent && mode.kind === "admitted" && !bootstrapIntent) throw new Error("WORKER_SIGNED_CHECKOUT_REQUIRED");
      assertCanReserve?.();
      if (workerParent) expose();
      executionSession = this.sessionFactory({
        requireRetirement: !!workerParent,
        assertWorkerStart: workerParent ? assertCanReserve : undefined,
        nativeCheckoutIntent: bootstrapIntent,
        sessionId: payload.sessionId,
        runId: payload.runId,
        workspaceScope,
        ...(executionDomain ? { executionDomain } : {}),
      });
      const session = await executionSession.acquire();
      if (session.lease.executionDomainDigest !== digest) {
        throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
      }
      if (bootstrapIntent) {
        if (!reservation) throw new Error("NATIVE_ISSUANCE_RESERVATION_REQUIRED");
        const original = toPersistedReference(session);
        if (!original.nativeSandboxBinding) throw new Error("NATIVE_SANDBOX_ORIGINAL_BINDING_UNAVAILABLE");
        await this.withIssuance(repository => {
          if (!repository.freezeIssuanceOriginalReference) throw new Error("NATIVE_ORIGINAL_REFERENCE_OWNER_REQUIRED");
          return repository.freezeIssuanceOriginalReference(checkoutId, reservation.issuanceToken, JSON.parse(JSON.stringify(original)));
        });
      }
      if (bootstrapIntent) {
        if (workerParent) assertCanReserve?.();
        await bootstrapNativeCheckoutBeforeReady(this.env, payload, workspaceScope, executionSession, bootstrapIntent);
      }
      const checkout = TaskCheckoutSchema.parse({
        kind: "task_checkout",
        checkoutId,
        snapshotId: snapshot.snapshotId,
        workspaceId: snapshot.workspaceId,
        threadId: identity.threadId,
        turnId: identity.turnId,
        runAttemptId: identity.runAttemptId,
        secureSessionId: session.sessionId,
        leaseId: session.lease.leaseId,
        sandboxId: session.lease.sandboxId,
        filesystemRoot,
        gitDir: `${filesystemRoot}/.git`,
        indexFile: `${filesystemRoot}/.git/index`,
        workingBranch: `task/${checkoutId}`,
        startTreeId: snapshot.authorizedTreeId,
        generation: session.lease.generation,
        status: "ready",
        settledAt: null,
        failureCode: null,
        createdAt: reservation?.createdAt ?? new Date().toISOString(),
      });
      // TaskCheckoutIssuer retains the established unmarked Native producer in
      // this same owner until the admitted physical path proves actual hosted
      // bootstrap, tools, review, Stop and recovery through the product. Migrate
      // its RuntimeExecutionResources caller before deleting this branch.
      readyDispatched = true;
      const issued = reservation
        ? {
            checkout: await this.withIssuance((repository) =>
              repository.completeIssuance(checkout, reservation.issuanceToken),
            ).catch(error => {
              // Reuse only this still-held session, with the original one-shot
              // token and an exact ready receipt. Never bootstrap a second time.
              if (!workerParent || !executionDomain || !digest) throw error;
              const domain = { digest, value: JSON.parse(serializeExecutionDomain(executionDomain)) as JsonValue };
              const original = JSON.parse(JSON.stringify(toPersistedReference(session))) as JsonValue;
              return this.withIssuance(repository => {
                if (!repository.confirmWorkerIssuance) throw error;
                return repository.confirmWorkerIssuance(checkout, reservation.issuanceToken, domain, original);
              });
            }),
          }
        : await withBrainPersistenceRepository(
            this.env,
            this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
            (client) => new PostgresTaskWorkspaceRepository(client),
            (taskWorkspaces) =>
              taskWorkspaces.issueSnapshotCheckout(snapshot, checkout),
          );
      const issuedCheckout: IssuedTaskCheckout = {
        checkout: issued.checkout,
        authorizedCommitId: snapshot.authorizedCommitId,
        workspaceScope,
        executionSession: new TaskCheckoutBoundExecutionSession(
          executionSession,
          issued.checkout,
          new TaskCheckoutLeaseCoordinator(this.env, this.repositoryOverride),
        ),
      } satisfies IssuedTaskCheckout;
      if (resumeSnapshot) {
        return {
          ...issuedCheckout,
          restoreWorkspaceProgress: () =>
            this.restoreResumeSnapshotSafely(
              payload,
              resumeSnapshot,
              snapshot,
              issued.checkout,
              workspaceScope,
              issuedCheckout.executionSession,
            ),
        };
      }
      return { ...issuedCheckout, fresh: true };
    } catch (error) {
      if (reservation && reservationDispatched) {
        try {
          await this.withIssuance((repository) =>
            repository.markIssuanceUnknown(checkoutId, reservation.issuanceToken),
          );
        } catch {
          /* The durable reserved/started/frozen state already prevents replay. */
        }
      }
      try {
        await executionSession?.release();
      } catch {
        throw new DomainError(
          "TASK_CHECKOUT_COMPENSATION_FAILED",
          "The isolated checkout could not be issued or safely released. Retry after capacity recovery.",
          503,
          true,
          payload.correlationId,
          {
            checkoutId,
            runAttemptId: identity.runAttemptId,
          },
        );
      }
      // A void release or lost Ready reply cannot discharge custody. Only
      // the original worker session can prove destruction before publication.
      if (mode.kind !== "legacy" && workerParent && !readyDispatched && executionSession?.workerRetirementConfirmed)
        mode.workerRetired?.();
      throw error;
    }
  }

  private async withIssuance<T>(
    operation: (repository: TaskCheckoutIssuanceRepository) => Promise<T>,
  ): Promise<T> {
    return await withBrainPersistenceRepository(
      this.env,
      this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
      (client) => new PostgresTaskWorkspaceRepository(client),
      async (repository) => {
        const candidate = repository as TaskWorkspaceRepository &
          Partial<TaskCheckoutIssuanceRepository>;
        if (
          typeof candidate.reserveIssuance !== "function" ||
          typeof candidate.beginIssuanceCallback !== "function" ||
          typeof candidate.freezeIssuanceDomain !== "function" ||
          typeof candidate.completeIssuance !== "function" ||
          typeof candidate.markIssuanceUnknown !== "function" ||
          typeof candidate.getCheckoutExecutionDomain !== "function" ||
          typeof candidate.getCheckoutExecutionDomainState !== "function"
        ) {
          throw new DomainError(
            "TASK_CHECKOUT_ISSUANCE_UNAVAILABLE",
            "Durable checkout issuance is unavailable.",
            503,
            false,
          );
        }
        return await operation(candidate as TaskCheckoutIssuanceRepository);
      },
    );
  }

  private validateExecutionDomain(
    value: unknown,
    payload: ExecuteRunPayload,
    snapshot: WorkspaceSnapshot,
    workspaceScope: SecureExecutionWorkspaceScope,
  ): ServerExecutionDomainBinding {
    const binding = snapshotExecutionDomain(value);
    const scope = binding.scope;
    if (
      scope.userId !== payload.userId ||
      scope.brainSessionId !== payload.sessionId ||
      scope.runId !== payload.runId ||
      scope.workspaceId !== workspaceScope.workspaceId ||
      scope.threadId !== workspaceScope.threadId ||
      scope.turnId !== workspaceScope.turnId ||
      scope.runAttemptId !== workspaceScope.runAttemptId ||
      snapshot.workspaceId !== workspaceScope.workspaceId ||
      snapshot.provenance.kind !== "authorized_repository" ||
      snapshot.provenance.authorizedByUserId !==
        userIdFromExternalId(payload.userId!)
    ) {
      throw new DomainError(
        "TASK_CHECKOUT_DOMAIN_SCOPE_MISMATCH",
        "The execution domain does not match this authorized checkout.",
        409,
        false,
        payload.correlationId,
      );
    }
    return binding;
  }

  private async findResumeBaseSnapshot(
    payload: ExecuteRunPayload,
    ref: ResumeWorkspaceSnapshotRef,
  ): Promise<WorkspaceSnapshot> {
    this.assertResumeSnapshotScope(payload, ref);
    return await withBrainPersistenceRepository(
      this.env,
      this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
      (client) => new PostgresTaskWorkspaceRepository(client),
      async (taskWorkspaces) => {
        const snapshot = await taskWorkspaces.getBySnapshotId(
          ref.baseSnapshotId,
        );
        if (
          !snapshot ||
          snapshot.workspaceId !== ref.workspaceId ||
          snapshot.authorizedCommitId !== ref.baseCommitSha ||
          snapshot.provenance.kind !== "authorized_repository" ||
          snapshot.provenance.authorizedByUserId !==
            userIdFromExternalId(payload.userId!)
        ) {
          throw new DomainError(
            "RESUME_WORKSPACE_BASE_UNAVAILABLE",
            "The authorized base for this saved workspace progress is unavailable.",
            409,
            false,
            payload.correlationId,
          );
        }
        const selection = payload.input.repositoryContext;
        if (
          !selection ||
          !selection.owner ||
          !selection.repo ||
          snapshot.repository.owner?.toLowerCase() !==
            selection.owner.toLowerCase() ||
          snapshot.repository.name.toLowerCase() !==
            selection.repo.toLowerCase()
        ) {
          throw new DomainError(
            "RESUME_WORKSPACE_REPOSITORY_MISMATCH",
            "The saved workspace progress does not match the selected repository.",
            409,
            false,
            payload.correlationId,
          );
        }
        return snapshot;
      },
    );
  }

  private assertResumeSnapshotScope(
    payload: ExecuteRunPayload,
    ref: ResumeWorkspaceSnapshotRef,
  ): void {
    const identity = payload.identity!;
    if (
      ref.userId !== userIdFromExternalId(payload.userId!) ||
      ref.workspaceId !== workspaceIdFromExternalId(identity.workspaceId) ||
      ref.threadId !== identity.threadId
    ) {
      throw new DomainError(
        "RESUME_WORKSPACE_SNAPSHOT_SCOPE_MISMATCH",
        "The saved workspace progress belongs to another user, thread, or workspace.",
        409,
        false,
        payload.correlationId,
      );
    }
  }

  private async restoreResumeSnapshot(
    payload: ExecuteRunPayload,
    ref: ResumeWorkspaceSnapshotRef,
    baseSnapshot: WorkspaceSnapshot,
    checkout: TaskCheckout,
    workspaceScope: SecureExecutionWorkspaceScope,
    executionSession: SecureExecutionSessionPort,
  ): Promise<void> {
    if (!this.env.EDIT_ARTIFACTS) {
      throw new DomainError(
        "RESUME_WORKSPACE_ARTIFACT_UNAVAILABLE",
        "Saved workspace progress cannot be restored because its artifact store is unavailable.",
        503,
        false,
        payload.correlationId,
      );
    }
    try {
      const patch = await new ResumeWorkspaceSnapshotStore(
        this.env.EDIT_ARTIFACTS,
      ).read(ref, {
        userId: userIdFromExternalId(payload.userId!),
        workspaceId: workspaceIdFromExternalId(payload.identity!.workspaceId),
        threadId: payload.identity!.threadId,
      });
      if (
        ref.workspaceId !== checkout.workspaceId ||
        ref.threadId !== checkout.threadId
      ) {
        throw new Error("Workspace snapshot scope does not match the checkout");
      }
      const git = new SecureGitArtifactClient(
        this.env,
        payload.sessionId,
        payload.runId,
        workspaceScope,
        executionSession,
      );
      const currentTree = await git.captureWorktreeSnapshot();
      const restoredTree =
        currentTree.treeSha === ref.terminalTreeSha
          ? currentTree.treeSha
          : currentTree.treeSha === baseSnapshot.authorizedTreeId
            ? await git.restoreWorktreeSnapshot(patch)
            : "";
      if (
        restoredTree !== ref.terminalTreeSha ||
        checkout.startTreeId !== baseSnapshot.authorizedTreeId
      ) {
        throw new Error("Restored workspace tree did not match its provenance");
      }
    } catch {
      throw new DomainError(
        "RESUME_WORKSPACE_RESTORE_FAILED",
        "Saved workspace progress could not be verified in the fresh checkout. No model request was started.",
        503,
        false,
        payload.correlationId,
        { runAttemptId: checkout.runAttemptId },
      );
    }
  }

  private async restoreResumeSnapshotSafely(
    payload: ExecuteRunPayload,
    ref: ResumeWorkspaceSnapshotRef,
    baseSnapshot: WorkspaceSnapshot,
    checkout: TaskCheckout,
    workspaceScope: SecureExecutionWorkspaceScope,
    executionSession: SecureExecutionSessionPort,
  ): Promise<void> {
    try {
      await this.restoreResumeSnapshot(
        payload,
        ref,
        baseSnapshot,
        checkout,
        workspaceScope,
        executionSession,
      );
    } catch (error) {
      await withBrainPersistenceRepository(
        this.env,
        this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
        (client) => new PostgresTaskWorkspaceRepository(client),
        async (taskWorkspaces) =>
          await taskWorkspaces.settle({
            checkoutId: checkout.checkoutId,
            status: "failed",
            settledAt: new Date().toISOString(),
            failureCode: "RESUME_WORKSPACE_RESTORE_FAILED",
          }),
      );
      try {
        await executionSession.release();
      } catch {
        throw new DomainError(
          "TASK_CHECKOUT_COMPENSATION_FAILED",
          "Workspace restoration failed and the secure checkout could not be safely released.",
          503,
          true,
          payload.correlationId,
          { checkoutId: checkout.checkoutId },
        );
      }
      throw error;
    }
  }

  private async findExistingCheckout(
    runAttemptId: string,
    correlationId: string,
  ): Promise<{
    readonly checkout: TaskCheckout;
    readonly snapshot: WorkspaceSnapshot;
  } | null> {
    return await withBrainPersistenceRepository(
      this.env,
      this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
      (client) => new PostgresTaskWorkspaceRepository(client),
      async (taskWorkspaces) => {
        const checkout = await taskWorkspaces.getByRunAttemptId(
          RunAttemptIdSchema.parse(runAttemptId),
        );
        if (!checkout) return null;
        const snapshot = await taskWorkspaces.getBySnapshotId(
          checkout.snapshotId,
        );
        if (!snapshot) {
          throw new DomainError(
            "TASK_CHECKOUT_SNAPSHOT_MISSING",
            "The isolated checkout has lost its immutable snapshot provenance.",
            503,
            false,
            correlationId,
          );
        }
        return { checkout, snapshot };
      },
    );
  }

  private async resumeExisting(
    payload: ExecuteRunPayload,
    checkout: TaskCheckout,
    snapshot: WorkspaceSnapshot,
    mode: CheckoutIssuanceMode["kind"],
    selection?: CloudCheckoutPin,
    resumeSnapshot?: ResumeWorkspaceSnapshotRef,
  ): Promise<IssuedTaskCheckout> {
    const identity = payload.identity!;
    if (
      checkout.workspaceId !==
        workspaceIdFromExternalId(identity.workspaceId) ||
      checkout.threadId !== identity.threadId ||
      checkout.turnId !== identity.turnId ||
      checkout.runAttemptId !== identity.runAttemptId ||
      checkout.snapshotId !== snapshot.snapshotId ||
      checkout.startTreeId !== snapshot.authorizedTreeId
    ) {
      throw new DomainError(
        "TASK_CHECKOUT_SCOPE_MISMATCH",
        "The persisted isolated checkout does not match this turn.",
        409,
        false,
        payload.correlationId,
        { checkoutId: checkout.checkoutId },
      );
    }
    if (checkout.status === "settled" || checkout.status === "failed") {
      throw new DomainError(
        "TASK_CHECKOUT_TERMINAL",
        "The isolated checkout has already settled and cannot be resumed.",
        409,
        false,
        payload.correlationId,
        { checkoutId: checkout.checkoutId, checkoutStatus: checkout.status },
      );
    }
    const workspaceScope = toSecureExecutionWorkspaceScope({
      runId: payload.runId,
      threadId: checkout.threadId,
      turnId: checkout.turnId,
      runAttemptId: checkout.runAttemptId,
      workspaceId: checkout.workspaceId,
      root: checkout.filesystemRoot,
    });
    // Only the canonical persisted row may authorize legacy behavior. Neither
    // callback omission nor a failed/partial custody read can select that path.
    const domainState = await this.withIssuance((repository) =>
      repository.getCheckoutExecutionDomainState(checkout.checkoutId),
    );
    if (domainState.kind !== (mode === "admitted" ? "marked" : "legacy")) {
      throw new DomainError(
        "TASK_CHECKOUT_DOMAIN_MODE_MISMATCH",
        "The persisted checkout belongs to a different issuance owner.",
        409,
        false,
        payload.correlationId,
      );
    }
    const persistedDomain =
      domainState.kind === "marked" ? domainState.domain : undefined;
    if (domainState.kind !== "legacy" && !persistedDomain) {
      throw new DomainError(
        "TASK_CHECKOUT_DOMAIN_SCOPE_MISMATCH",
        "The persisted execution domain is unavailable.",
        409,
        false,
        payload.correlationId,
      );
    }
    const executionDomain = persistedDomain
      ? this.validateExecutionDomain(
          persistedDomain.value,
          payload,
          snapshot,
          workspaceScope,
        )
      : undefined;
    if (
      executionDomain &&
      (await executionDomainDigest(executionDomain)) !== persistedDomain?.digest
    ) {
      throw new DomainError(
        "TASK_CHECKOUT_DOMAIN_SCOPE_MISMATCH",
        "The persisted execution domain digest is invalid.",
        409,
        false,
        payload.correlationId,
      );
    }
    const originalReference = executionDomain?.domain === "legioncode_native"
      ? validateNativeOriginalSessionReference(await this.withIssuance(repository => {
        if (!repository.getCheckoutOriginalReference) throw new Error("NATIVE_ORIGINAL_REFERENCE_OWNER_REQUIRED");
        return repository.getCheckoutOriginalReference(checkout.checkoutId);
      }), { secureSessionId: checkout.secureSessionId, leaseId: checkout.leaseId,
        sandboxId: checkout.sandboxId, generation: checkout.generation, executionDomainDigest: persistedDomain!.digest })
      : undefined;
    const executionSession = this.sessionFactory({
      sessionId: payload.sessionId,
      runId: payload.runId,
      workspaceScope,
      executionDomain,
      persistedReference: originalReference ?? {
        secureSessionId: checkout.secureSessionId,
        leaseId: checkout.leaseId,
        sandboxId: checkout.sandboxId,
        generation: checkout.generation,
        ...(persistedDomain
          ? { executionDomainDigest: persistedDomain.digest }
          : {}),
      },
    });
    let handle: SecureExecutionSessionHandle;
    try {
      handle = await executionSession.acquire();
    } catch {
      throw new DomainError(
        "TASK_CHECKOUT_RESUME_UNAVAILABLE",
        "The isolated checkout session could not be resumed. Retry after secure runtime recovery.",
        503,
        true,
        payload.correlationId,
        { checkoutId: checkout.checkoutId },
      );
    }
    if (
      persistedDomain &&
      (handle.lease.executionDomainDigest !== persistedDomain.digest ||
        handle.sessionId !== checkout.secureSessionId ||
        handle.lease.leaseId !== checkout.leaseId ||
        handle.lease.sandboxId !== checkout.sandboxId ||
        handle.lease.generation !== checkout.generation)
    ) {
      throw new DomainError(
        "TASK_CHECKOUT_RESUME_UNAVAILABLE",
        "Only the original frozen checkout generation may be resumed.",
        409,
        false,
        payload.correlationId,
      );
    }
    if (executionDomain?.domain === "legioncode_native") {
      if (!executionSession.verifyNativeCheckoutReady) throw new Error("NATIVE_BOOTSTRAP_OWNER_REQUIRED");
      await executionSession.verifyNativeCheckoutReady(nativeCheckoutBootstrapIntent(snapshot, checkout.checkoutId, checkout.filesystemRoot, selection?.snapshot));
    }
    // The unmarked response must also remain unmarked; never adopt a marked
    // response just because a legacy caller omitted the domain expectation.
    if (!persistedDomain && handle.lease.executionDomainDigest !== undefined) {
      throw new Error("EXECUTION_DOMAIN_BINDING_UNAVAILABLE");
    }
    const resumedCheckout =
      handle.lease.leaseId === checkout.leaseId &&
      handle.lease.sandboxId === checkout.sandboxId &&
      handle.lease.generation === checkout.generation
        ? checkout
        : await new TaskCheckoutLeaseCoordinator(
            this.env,
            this.repositoryOverride,
          ).adopt(checkout, handle);
    const issued: IssuedTaskCheckout = {
      checkout: resumedCheckout,
      authorizedCommitId: snapshot.authorizedCommitId,
      workspaceScope,
      executionSession: new TaskCheckoutBoundExecutionSession(
        executionSession,
        resumedCheckout,
        new TaskCheckoutLeaseCoordinator(this.env, this.repositoryOverride),
      ),
    };
    if (resumeSnapshot) {
      return {
        ...issued,
        restoreWorkspaceProgress: () =>
          this.restoreResumeSnapshotSafely(
            payload,
            resumeSnapshot,
            snapshot,
            resumedCheckout,
            workspaceScope,
            issued.executionSession,
          ),
      };
    }
    return issued;
  }
}
