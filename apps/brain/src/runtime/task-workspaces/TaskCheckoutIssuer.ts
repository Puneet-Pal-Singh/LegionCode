import { SavedPlanIntentSchema, savedPlanCheckoutId } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { ExecutionService } from "../../services/ExecutionService";
import { matchesFreshPlanBase, pin, readChatPin } from "./CloudCheckout";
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
  type SecureExecutionSessionHandle, type PlanGuard,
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
  readonly issuance:
    | { readonly kind: "new"; readonly checkoutId: TaskCheckout["checkoutId"]; readonly snapshot: WorkspaceSnapshot }
    | { readonly kind: "existing"; readonly snapshot: WorkspaceSnapshot };
  readonly checkout: TaskCheckout;
  readonly savedPlan?: true;
  readonly authorizedCommitId: string;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
  readonly executionSession: SecureExecutionSessionPort;
  /** Called after the canonical pinned repository bootstrap and before model work. */
  readonly restoreWorkspaceProgress?: (assertCanDispatch: () => void) => Promise<void>;
}

export type SecureExecutionSessionFactory = (input: {
  readonly sessionId: string;
  readonly runId: string;
  readonly workspaceScope: SecureExecutionWorkspaceScope;
  readonly persistedReference?: PersistedSecureExecutionSessionReference;
  readonly executionDomain?: ServerExecutionDomainBinding;
  readonly nativeCheckoutIntent?: NativeCheckoutBootstrapIntent;
}) => SecureExecutionSessionPort & { borrowOriginal?(): Promise<SecureExecutionSessionHandle> };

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
  readonly planGuard?: PlanGuard;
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
  | {
      readonly kind: "admitted";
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
            planGuard: options.planGuard,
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
    if (existing) {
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
        resumeSnapshot,
      );
    }

    noExistingOwnership(); // Positive lookup absence, before any new secure acquire.
    const assertCanReserve = mode.kind === "admitted" ? await mode.beforeNewCheckout?.() : undefined;
    const capturedSnapshot = resumeSnapshot
      ? await this.findResumeBaseSnapshot(payload, resumeSnapshot)
      : await this.capture.capture({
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
    const resumedPlan = payload.input.mode === "plan" ? resumeSnapshot : undefined;
    if (resumedPlan) options?.planGuard?.check();
    const environment = resumedPlan && await pin(this.env, {
      userId: payload.userId, sessionId: payload.sessionId, runId: payload.runId,
      correlationId: payload.correlationId, project: { ...repository, owner: repository.owner, repo: repository.repo },
    });
    const savedPlan = mode.kind === "legacy" && environment === null ? resumedPlan : undefined;
    if (resumedPlan && !savedPlan && !matchesFreshPlanBase(snapshot, resumedPlan, mode.kind === "admitted", environment)) {
      throw new DomainError("RESUME_WORKSPACE_RESTORE_FAILED",
        "This checkout cannot restore the saved Plan tree.", 409, false, payload.correlationId);
    }
    if (resumedPlan) options?.planGuard?.check();
    const checkoutId = savedPlan
      ? await savedPlanCheckoutId(snapshot.workspaceId, identity.runAttemptId) : createTaskCheckoutId();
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
          }
        : undefined;
    assertCanReserve?.();
    if (!reservation) expose();
    let reservationDispatched = false;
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
        ? nativeCheckoutBootstrapIntent(snapshot, checkoutId, filesystemRoot) : undefined;
      executionSession = this.sessionFactory({
        nativeCheckoutIntent: bootstrapIntent,
        sessionId: payload.sessionId,
        runId: payload.runId,
        workspaceScope,
        ...(executionDomain ? { executionDomain } : {}),
      });
      let session: SecureExecutionSessionHandle;
      if (savedPlan) {
        if (!options?.planGuard || !this.env.EDIT_ARTIFACTS || snapshot.repository.provider !== "github" ||
            this.env.NATIVE_CHECKOUT_MODE !== undefined) throw new Error("Saved Plan owner unavailable");
        const guard = options.planGuard;
        guard.check();
        const userId = userIdFromExternalId(payload.userId);
        const patch = await new ResumeWorkspaceSnapshotStore(this.env.EDIT_ARTIFACTS).read(savedPlan,
          { userId, workspaceId: workspaceScope.workspaceId, threadId: workspaceScope.threadId });
        const intent = SavedPlanIntentSchema.parse({
          mode: "plan", environment: null, brainSessionId: payload.sessionId, userId, checkoutId,
          repository: { owner: repository.owner, name: repository.repo, authorizedCommitId: snapshot.authorizedCommitId },
          workspaceScope, branch: "task/" + checkoutId, baseTreeSha: snapshot.authorizedTreeId, snapshot: savedPlan,
        });
        guard.check();
        session = await new ExecutionService(this.env, payload.sessionId, payload.runId, payload.userId,
          workspaceScope, executionSession).acquireSavedPlan({ intent, patch, guard });
      } else session = await executionSession.acquire();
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
      if (bootstrapIntent) await bootstrapNativeCheckoutBeforeReady(this.env, payload, workspaceScope, executionSession, bootstrapIntent);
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
      const issued = reservation
        ? {
            checkout: await this.withIssuance((repository) =>
              repository.completeIssuance(checkout, reservation.issuanceToken),
            ),
          }
        : await withBrainPersistenceRepository(
            this.env,
            this.repositoryOverride ?? this.env.AUTH_TASK_WORKSPACE_REPOSITORY,
            (client) => new PostgresTaskWorkspaceRepository(client),
            (taskWorkspaces) =>
              taskWorkspaces.issueSnapshotCheckout(snapshot, checkout),
          );
      const issuedCheckout: IssuedTaskCheckout = {
        issuance: { kind: "new", checkoutId, snapshot },
        checkout: issued.checkout,
        authorizedCommitId: snapshot.authorizedCommitId,
        workspaceScope,
        executionSession: new TaskCheckoutBoundExecutionSession(
          executionSession,
          issued.checkout,
          new TaskCheckoutLeaseCoordinator(this.env, this.repositoryOverride),
        ),
      } satisfies IssuedTaskCheckout;
      if (savedPlan) return { ...issuedCheckout, savedPlan: true };
      if (resumeSnapshot) {
        return {
          ...issuedCheckout,
          restoreWorkspaceProgress: (assertCanDispatch) =>
            this.restoreResumeSnapshot(
              payload,
              resumeSnapshot,
              snapshot,
              issued.checkout,
              workspaceScope,
              issuedCheckout.executionSession,
              mode.kind,
              assertCanDispatch,
            ),
        };
      }
      return issuedCheckout;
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
        // A lost publication reply may already belong to the durable checkout.
        if (!savedPlan) await executionSession?.release();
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
      // The concrete release port may resolve on HTTP404; a void result
      // is not an exact physical closure receipt. Keep this exposure unknown.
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
    issuance: CheckoutIssuanceMode["kind"] | "existing",
    assertCanDispatch: () => void,
  ): Promise<void> {
    // The preparation or run lifecycle that claimed this checkout owns cleanup.
    const verifyOnly = payload.input.mode === "plan";
    if (!this.env.EDIT_ARTIFACTS) {
      throw new DomainError(
        "RESUME_WORKSPACE_ARTIFACT_UNAVAILABLE",
        "Saved workspace progress cannot be restored because its artifact store is unavailable.",
        503,
        false,
        payload.correlationId,
      );
    }
    // Only a guard rejection is a Stop. Storage and Git can independently
    // reject with AbortError while a Stop is pending.
    let dispatchBlocked = false;
    const guard = () => {
      try {
        assertCanDispatch();
      } catch (error) {
        dispatchBlocked = true;
        throw error;
      }
    };
    try {
      guard();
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
        guard,
        issuance === "legacy" && payload.input.mode === "plan"
          ? checkout
          : undefined,
      );
      const current = await git.captureWorktreeSnapshot();
      if (
        checkout.startTreeId !== baseSnapshot.authorizedTreeId ||
        current.headSha !== baseSnapshot.authorizedCommitId
      ) {
        throw new Error("Workspace checkout did not match its saved base");
      }
      if (current.treeSha !== ref.terminalTreeSha) {
        if (verifyOnly || current.treeSha !== baseSnapshot.authorizedTreeId) {
          throw new Error("Workspace tree cannot accept saved progress");
        }
        const restored = await git.restoreWorktreeSnapshot(patch, current);
        if (
          restored.headSha !== baseSnapshot.authorizedCommitId ||
          restored.treeSha !== ref.terminalTreeSha
        ) {
          throw new Error("Restored workspace did not match its provenance");
        }
      }
      guard();
    } catch (error) {
      if (dispatchBlocked) throw error;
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
    let originalOnly = false;
    try {
      // Ordinary resume can replace a lost sandbox. Only a confirmed prepared
      // environment may retain that recovery path for an unsigned Plan.
      // Never consult project defaults or create a pin during this lookup.
      if (mode === "legacy" && payload.input.mode === "plan") {
        originalOnly = !!resumeSnapshot || !this.env.EDIT_ARTIFACTS ||
          !await readChatPin(this.env, payload.userId!, payload.sessionId);
      }
      if (originalOnly) {
        if (!executionSession.borrowOriginal) throw new Error("Original checkout session unavailable");
        handle = await executionSession.borrowOriginal();
        if (handle.sessionId !== checkout.secureSessionId || handle.lease.leaseId !== checkout.leaseId ||
            handle.lease.sandboxId !== checkout.sandboxId || handle.lease.generation !== checkout.generation)
          throw new Error("Original checkout lease changed");
      } else {
        handle = await executionSession.acquire();
      }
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
      await executionSession.verifyNativeCheckoutReady(nativeCheckoutBootstrapIntent(snapshot, checkout.checkoutId, checkout.filesystemRoot));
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
      issuance: { kind: "existing", snapshot },
      checkout: resumedCheckout,
      authorizedCommitId: snapshot.authorizedCommitId,
      workspaceScope,
      executionSession: new TaskCheckoutBoundExecutionSession(
        executionSession,
        resumedCheckout,
        new TaskCheckoutLeaseCoordinator(this.env, this.repositoryOverride),
        originalOnly,
      ),
    };
    if (resumeSnapshot) {
      return {
        ...issued,
        restoreWorkspaceProgress: (assertCanDispatch) =>
          this.restoreResumeSnapshot(
            payload,
            resumeSnapshot,
            snapshot,
            resumedCheckout,
            workspaceScope,
            issued.executionSession,
            "existing",
            assertCanDispatch,
          ),
      };
    }
    return issued;
  }
}
