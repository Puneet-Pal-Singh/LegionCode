import { devicePublication, publishReviewedPrompt, VerifyWorker } from "./ReviewedPromptAdmission";
import { withAdmissionEvidence } from "../services/turn-admissions/ReviewedWorker";
import { NativeUserInput } from "@repo/runtime-kernel";
import { PrivateChatRequestSchema, PrivateReviewRequestSchema } from "@repo/platform-protocol";
import type { DurableObjectState as LegacyDurableObjectState } from "@cloudflare/workers-types";
import type { CoreMessage } from "ai";
import { UserInputResponses } from "@legioncode/app-server/server";
import { z } from "zod";
import { withLiveLifecycleReads } from "@repo/persistence";
import type {
  LifecycleEventStore,
  TurnAdmissionRecord,
} from "@repo/persistence";
import {
  ApprovalDecisionKindSchema,
  RUN_EVENT_TYPES,
  RUN_TERMINAL_STATES,
  RUN_WORKFLOW_STEPS,
  type RunEvent,
} from "@repo/shared-types";
import {
  WorkerApprovalScopeSchema,
  ApprovalDecisionSchema,
  ApprovalGrantScopeSchema,
  type ApprovalGrantScope,
  ApprovalIdSchema,
  createRunAttemptId,
  EventSequenceSchema,
  RunAttemptIdSchema,
  RuntimeDiagnosticSchema,
  type RuntimeDiagnostic,
  ThreadIdSchema,
  type LifecycleEvent,
  RunIdSchema,
  WorkspaceIdSchema,
  TurnScopeBootstrapRequestSchema,
  TurnScopeBootstrapSchema,
  TurnIdSchema,
  InterruptSubagentParamsSchema,
  MessageSubagentParamsSchema,
  TurnPermissionsParamsSchema,
  CompactTurnRequestSchema,
  CompactTurnResponseSchema,
  SubmitUserInputResponseRequestSchema,
  runIdFromTurnId,
  userIdFromExternalId,
  type TurnId,
  type ProtocolError,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import {
  PermissionApprovalStore,
  RunEventRecorder,
  RunEventRepository,
  projectRunActivityFeed,
  projectRunSummaryFromEvents,
  tagRuntimeStateSemantics,
  RunRepository,
  TaskRepository,
  RuntimeKernelNativeRunner,
} from "@legioncode/execution-engine/runtime";
import type { Env } from "../types/ai";
import { parseExecuteRunRequest } from "./parsing/RunEngineRequestParser";
import type { ExecuteRunPayload } from "./parsing/ExecuteRunPayloadSchema";
import { scheduleClaimedInitialThreadTitle } from "../services/thread-titles/InitialThreadTitleScheduler";
import { prepareRuntimeExecutionResources } from "./RuntimeExecutionResources";
import { runAdmissionLeaseForAttempt } from "./RunAdmissionLimiterClient";
import { settleUnclaimedStartupFailure } from "../services/thread-inputs/AdmittedTurnExecutionService";
import { StartupSettlement, type SettlementStatus } from "./StartupSettlement";
import { RunExecutionLock } from "./RunExecutionLock";
import { buildAdmissionPolicy } from "./RunAdmissionPolicy";
import { StartupHandoff } from "./StartupHandoff";
import { RunAdmissionService, settledAdmissionRejection } from "./RunAdmissionService";
import type { NativeAttemptObserver, NativePreparationCleanupReceipt } from "./RetainedNativeAttempt";
import { resolveNativeAdmissionExecutionInput } from "./NativeAdmissionExecutionInput";
import type { NativeProviderCredentialContext } from "../services/providers/NativeProviderCredentialResolver";
import {
  DomainError,
  isDomainError,
  mapDomainErrorToHttp,
} from "../domain/errors";
import { parseRequestBody, validateWithSchema } from "../http/validation";
import { mapRunExecutionErrorToDomain } from "./RunExecutionErrorMapper";
import {
  sanitizeLogText,
  sanitizeUnknownError,
} from "../core/security/LogSanitizer";
import { buildRunEngineRuntimeDebugPayload } from "../core/observability/runtime";
import { runtimeFailureCause } from "./RuntimeDiagnostic";
import { formatDiagnosticLogLine } from "../lib/diagnostic-log";
import { parseTraceparent } from "@repo/observability";
import { reportBrainError } from "../core/observability/BrainErrorReporter";
import {
  runEngineErrorResponse,
  runEngineJsonResponse,
  withRunEngineHeaders,
} from "./RunEngineHttpResponse";
import {
  HOSTED_TURN_DIFF_OWNER_HEADER,
  readLatestTurnDiff,
} from "../services/edit-artifacts/HostedTurnDiffReader";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { withTranscriptRepository } from "../services/sessions/TranscriptPersistenceFactory";
import { RunEngineCanonicalEventSink } from "./RunEngineCanonicalEventSink";
import {
  InMemoryRunInterruptRegistry,
  type RunInterruptRegistry,
} from "./RunInterruptRegistry";
import { settleEmptyRuntimeLifecycle, settleFencedNativeLifecycle, settleOwnedStartupFailure } from "./RuntimeLifecycleSettlement";
import { acknowledgePersistedNativeStop, confirmStartupStopFence, retryPendingStopFence, unownedStopScope } from "./PersistedNativeStop";
import {
  InMemoryRunContextCompactionRegistry,
  type RunContextCompactionRegistry,
} from "./RunContextCompactionRegistry";
import {
  InMemoryRunThreadInputRegistry,
  type RunThreadInputRegistry,
} from "./RunThreadInputRegistry";
import {
  InMemoryRunApprovalResolutionRegistry,
  type RunApprovalResolutionRegistry,
} from "./RunApprovalResolutionRegistry";
import {
  BrainWorkspaceIdSchema,
  RunInterruptIdentitySchema,
  RunInterruptRequestSchema,
  type RunInterruptRequest,
  type RunInterruptIdentity,
} from "./RunInterruptContract";
import { ChatImageAttachmentRefSchema } from "@repo/shared-types";
import { ChatMediaStore } from "../services/chat/ChatMediaStore";
import { resolveChatImageSettings } from "../services/chat/ChatImageSettings";
import { BrainLifecycleEventStore } from "../services/lifecycle/BrainLifecycleEventStore";
import { RuntimeWorkspaceScopeResponseSchema } from "./RuntimeWorkspaceScope";
import { checkoutFailure } from "./task-workspaces/TaskCheckoutRunLifecycle";
import {
  TaskCheckoutExecutionOrchestrator,
  type TaskCheckoutScopeResolutionPort,
} from "./task-workspaces/TaskCheckoutExecutionOrchestrator";

const ApprovalDecisionRequestSchema = z.object({
  runId: RunIdSchema,
  requestId: z.string().min(1),
  decision: ApprovalDecisionKindSchema,
});
const LifecycleApprovalDecisionRequestSchema = z
  .object({
    turnId: TurnIdSchema,
    approvalId: ApprovalIdSchema,
    workerReviewId: z.string().uuid().optional(),
    ownerUserId: z.string().min(1).optional(),
    decision: ApprovalDecisionSchema,
    grantScope: ApprovalGrantScopeSchema.or(z.literal("once")).optional(),
    decidedBy: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
  })
  .superRefine((payload, context) => {
    if (payload.grantScope && payload.decision !== "approved") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Approval grants require an approved decision",
        path: ["grantScope"],
      });
    }
  });
const LifecycleEventsQuerySchema = z.object({
  turnId: TurnIdSchema,
  afterSequence: EventSequenceSchema.nullable(),
  limit: z.number().int().min(1).max(1_000),
});
const TurnDiffQuerySchema = z.object({ turnId: TurnIdSchema });
const RuntimeThreadInputRequestSchema = z.object({
  sessionId: z.string().uuid(),
  userId: z.string().trim().min(1).max(200),
  runId: RunIdSchema,
  workspaceId: BrainWorkspaceIdSchema,
  threadId: ThreadIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  inputId: z.string().uuid(),
  clientInputId: z.string().trim().min(1).max(200),
  transcriptMessageId: z.string().trim().min(1).max(200),
  text: z.string().max(100_000),
  mediaRefs: z.array(ChatImageAttachmentRefSchema).max(8),
}).strict().refine((value) => value.text.trim().length > 0 || value.mediaRefs.length > 0, {
  message: "Provide text or at least one image.",
});
export interface RunEngineRequestLock {
  <T>(runId: string, operation: () => Promise<T>): Promise<T>;
  hasQueuedOrActiveRun: (runId: string) => boolean;
}

export interface CanonicalRunEventSink {
  persist(event: RunEvent, correlationId: string): Promise<void>;
}

export interface RunEngineRequestHandlerDependencies {
  canonicalEventSink?: CanonicalRunEventSink;
  lifecycleEventStore?: LifecycleEventStore;
  interruptRegistry?: RunInterruptRegistry;
  approvalResolutionRegistry?: RunApprovalResolutionRegistry;
  contextCompactionRegistry?: RunContextCompactionRegistry;
  threadInputRegistry?: RunThreadInputRegistry;
  taskCheckoutScopeResolver?: TaskCheckoutScopeResolutionPort;
}

// This is the existing DO scope entry, not an execution queue or lifecycle log.
const TurnRuntimeIdentitySchema = RunInterruptIdentitySchema.extend({
  // Existing saved entries may already use the canonical workspace alias.
  workspaceId: z.union([BrainWorkspaceIdSchema, WorkspaceIdSchema]),
  ownerUserId: z.string().min(1).optional(),
  revisionOfTurnId: TurnIdSchema.optional(),
  continuationOfTurnId: TurnIdSchema.optional(),
  originalPromptId: z.string().min(1).optional(),
  plannedExecutionClaimId: z.string().uuid().optional(),
  preparing: z.boolean().optional(),
  pendingInterruptReason: z.string().min(1).max(2_000).optional(),
}).strict();
type TurnRuntimeIdentity = z.infer<typeof TurnRuntimeIdentitySchema>;

// Before the admission read succeeds, a bootstrap is only a candidate. Keep
// it private and separate from authorized runtime mappings until SQL matches.
const EARLY_ROLLBACK_PREFIX = "startup-rollback:";
const EarlyRollback = z.object({
  retireOnly: z.literal(true).optional(),
  identity: TurnScopeBootstrapSchema,
  runId: RunIdSchema,
  sessionId: RunInterruptIdentitySchema.shape.sessionId,
  claimId: z.string().uuid(),
  userId: z.string().min(1),
  workspaceId: BrainWorkspaceIdSchema,
  lease: z.object({
    created: z.literal(true), generation: z.string().min(1).max(256), leaseId: z.string().min(1),
  }).strict(),
  expiresAt: z.number().int().positive(),
}).strict();
type EarlyRollback = z.infer<typeof EarlyRollback>;

function settlementIdentity(identity: TurnRuntimeIdentity) {
  return {
    turnId: identity.turnId,
    runAttemptId: identity.runAttemptId,
    threadId: identity.threadId,
    workspaceId: workspaceIdFromExternalId(identity.workspaceId),
    revisionOfTurnId: identity.revisionOfTurnId,
    continuationOfTurnId: identity.continuationOfTurnId,
    originalPromptId: identity.originalPromptId,
  };
}

function sameRuntimeAdmission(identity: TurnRuntimeIdentity, admission: TurnAdmissionRecord | null): admission is TurnAdmissionRecord {
  return admission !== null && admission.state === "admitted" && admission.userId === identity.ownerUserId &&
    admission.sessionId === identity.sessionId && admission.runId === identity.runId &&
    admission.workspaceId !== null && workspaceIdFromExternalId(admission.workspaceId) === workspaceIdFromExternalId(identity.workspaceId) &&
    admission.threadId === identity.threadId && admission.turnId === identity.turnId && admission.runAttemptId === identity.runAttemptId &&
    admission.revisionOfTurnId === (identity.revisionOfTurnId ?? null) &&
    admission.continuationOfTurnId === (identity.continuationOfTurnId ?? null) &&
    admission.originalPromptId === (identity.originalPromptId ?? null);
}

export class RunEngineRequestHandler {
  private readonly lifecycleStore: LifecycleEventStore;
  private readonly durableStore: LifecycleEventStore;
  // Serialize startup registration, Stop and replay settlement per turn.
  // Execution itself must never hold this lock: Stop needs to reach it.
  private readonly turnCommands = new RunExecutionLock();
  private readonly reconcilingRuns = new Set<string>();
  private readonly turnToRunMap = new Map<string, string>();
  private readonly turnRuntimeIdentities = new Map<
    string,
    TurnRuntimeIdentity
  >();
  private readonly interruptRegistry: RunInterruptRegistry;
  private readonly approvalResolutionRegistry: RunApprovalResolutionRegistry;
  private readonly userInputResponses = new UserInputResponses();
  private readonly nativeTurnOwners = new Map<TurnId, RuntimeKernelNativeRunner>();
  private readonly contextCompactionRegistry: RunContextCompactionRegistry;
  private readonly threadInputRegistry: RunThreadInputRegistry;
  private turnToRunMapLoaded = false;

  private static readonly TURN_MAP_STORAGE_KEY = "turnToRunMap";
  private static readonly TURN_IDENTITY_STORAGE_KEY = "turnRuntimeIdentities";

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
    private readonly withExecutionLock: RunEngineRequestLock,
    _removedEventStream?: never,
    private readonly dependencies: RunEngineRequestHandlerDependencies = {},
  ) {
    // Interleaved reads and execution in this run share commit notifications.
    this.durableStore = dependencies.lifecycleEventStore ?? new BrainLifecycleEventStore(env);
    this.lifecycleStore = withLiveLifecycleReads(this.durableStore);
    this.interruptRegistry =
      dependencies.interruptRegistry ?? new InMemoryRunInterruptRegistry();
    this.approvalResolutionRegistry =
      dependencies.approvalResolutionRegistry ??
      new InMemoryRunApprovalResolutionRegistry();
    this.contextCompactionRegistry =
      dependencies.contextCompactionRegistry ??
      new InMemoryRunContextCompactionRegistry();
    this.threadInputRegistry =
      dependencies.threadInputRegistry ?? new InMemoryRunThreadInputRegistry();
  }

  private async recordRuntimeFailure(identity: Pick<TurnRuntimeIdentity, "turnId" | "runAttemptId">,
    phase: RuntimeDiagnostic["phase"], cause: RuntimeDiagnostic["cause"]) {
    if (this.env.ENVIRONMENT !== "development") return;
    const { turnId, runAttemptId } = identity;
    const diagnostic: RuntimeDiagnostic = { turnId, runAttemptId, at: new Date().toISOString(), phase, cause };
    try {
      const key = "failure:" + turnId;
      // Reconciliation describes the aftermath. Keep the original exception if known.
      if (phase === "reconciliation") {
        const saved = RuntimeDiagnosticSchema.safeParse(await this.ctx.storage.get(key));
        if (saved.success && saved.data.turnId === turnId && saved.data.runAttemptId === runAttemptId) return;
      }
      await this.ctx.storage.put(key, diagnostic);
      console.warn(formatDiagnosticLogLine("run/runtime", "execution-failed", diagnostic));
    } catch {
      console.warn("[run/runtime] Failed to record execution diagnostic");
    }
  }

  private readWorkerResults(admission: TurnAdmissionRecord, claimId?: string) {
    if (!(this.durableStore instanceof BrainLifecycleEventStore))
      throw new Error("Missing hosted worker recovery store");
    return this.durableStore.readFencedWorkerResults(admission, claimId);
  }

  private async withReconciliationLock(runId: string, operation: () => Promise<void>): Promise<void> {
    // Cover the full interval from lock reservation through release.
    this.reconcilingRuns.add(runId);
    try {
      await this.withExecutionLock(runId, operation);
    } finally {
      this.reconcilingRuns.delete(runId);
    }
  }

  private isUnownedIdentity(identity: TurnRuntimeIdentity): boolean {
    return this.turnRuntimeIdentities.get(identity.turnId) === identity &&
      !this.interruptRegistry.hasActiveOwner(identity.turnId) &&
      !this.approvalResolutionRegistry.has(identity.turnId) && !this.nativeTurnOwners.has(identity.turnId);
  }

  private async repairEarlyRollback(key: string, saved: EarlyRollback, startupOwner = false) {
    const { identity, runId, sessionId, userId, workspaceId, lease } = saved;
    const { turnId, threadId, runAttemptId } = identity;
    if (saved.expiresAt <= Date.now() || lease.leaseId !== runAdmissionLeaseForAttempt(runAttemptId).leaseId ||
        workspaceIdFromExternalId(identity.workspaceId) !== workspaceIdFromExternalId(workspaceId)) {
      await this.ctx.storage.delete(key);
      return;
    }
    await this.ensureTurnToRunMapLoaded();
    const admission = await withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(turnId));
    const candidate = { ...identity, runId, sessionId, ownerUserId: userId };
    const stored = this.turnRuntimeIdentities.get(turnId);
    if (!sameRuntimeAdmission(candidate, admission) || admission.workspaceId !== workspaceId ||
        admission.harnessSelection?.selection != null ||
        (stored && !sameRuntimeAdmission({ ...stored, ownerUserId: stored.ownerUserId ?? userId }, admission))) {
      await this.ctx.storage.delete(key);
      return;
    }
    if ((!startupOwner && this.interruptRegistry.hasActiveOwner(turnId)) ||
        this.approvalResolutionRegistry.has(turnId) || this.nativeTurnOwners.has(turnId)) return;

    // The receipt sweep precedes settlement. A saved Stop must fence the
    // row first, then this receipt can only retire its exact generation.
    let pending = admission.executionState === "pending";
    if (pending && stored?.pendingInterruptReason?.trim()) {
      if (!stored.ownerUserId || !await retryPendingStopFence(this.env, admission, () => this.isUnownedIdentity(stored))) return;
      pending = false;
    }

    // A running row already has its own durable intent, including after an
    // ambiguous settlement COMMIT. Only normal wake fencing may recover it.
    if (admission.executionState === "running" || (saved.retireOnly && pending)) {
      await this.ctx.storage.delete(key);
      return;
    }
    const claimId = stored?.plannedExecutionClaimId ?? saved.claimId;
    if (pending) {
      await this.mapTurnToRun(turnId, runId, {
        ...candidate, plannedExecutionClaimId: claimId, preparing: true,
        pendingInterruptReason: stored?.pendingInterruptReason,
      });
    }
    try {
      const result = await new StartupHandoff(this.env, this.ctx.storage).rollback({
        turnId, runAttemptId, threadId, claimId, runId, sessionId, userId, workspaceId,
      }, lease, crypto.randomUUID(), pending ? "reconcile_handoff" : "retire_handoff");
      await this.ctx.storage.delete(key).catch(() => console.warn("[run/admission] Rollback cleanup deferred"));
      if (result.status === "rolled_back") return { turnId, claimId };
    } catch (error) {
      if (!(error instanceof DomainError && error.code === "RUN_STARTUP_OWNERSHIP_LOST")) throw error;
      await this.ctx.storage.delete(key);
    }
  }

  private async retryEarlyRollbacks(): Promise<void> {
    const entries = await this.ctx.storage.list({ prefix: EARLY_ROLLBACK_PREFIX, limit: 32 });
    for (const [key, raw] of entries) {
      const saved = EarlyRollback.safeParse(raw);
      if (!saved.success || saved.data.expiresAt <= Date.now()) {
        await this.ctx.storage.delete(key);
        continue;
      }
      const { runId } = saved.data;
      if (this.reconcilingRuns.has(runId) || this.withExecutionLock.hasQueuedOrActiveRun(runId)) continue;
      await this.withReconciliationLock(runId, async () => {
        try {
          await this.repairEarlyRollback(key, saved.data);
        } catch {
          console.warn("[run/admission] Early rollback remains unresolved");
        }
      });
    }
  }

  /** Same-DO wake reconciles only the recorded PG claim; it never resumes work. */
  async reconcileRuntimeClaims(replayTurnId?: TurnId): Promise<void> {
    await this.ensureTurnToRunMapLoaded();
    await this.retryEarlyRollbacks().catch(() => console.warn("[run/admission] Rollback sweep deferred"));
    let cleanupAttempts = 0;
    let retired = false;
    for (const identity of this.turnRuntimeIdentities.values()) {
      const claimId = identity.plannedExecutionClaimId;
      if (!claimId && !identity.pendingInterruptReason?.trim()) continue;
      if (!identity.ownerUserId || this.interruptRegistry.hasActiveOwner(identity.turnId)) continue;
      // Replay, Stop and Steer must not wait behind a running continuation
      // for a previous turn sharing its run ID. Revisit it on the next wake.
      if (this.reconcilingRuns.has(identity.runId) || this.withExecutionLock.hasQueuedOrActiveRun(identity.runId)) continue;
      await this.withReconciliationLock(identity.runId, async () => {
        const stillCurrent = () => this.isUnownedIdentity(identity);
        if (!stillCurrent()) return;
        const observed = await withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(identity.turnId));
        if (!sameRuntimeAdmission(identity, observed) || observed.harnessSelection?.selection != null) return;
        // A planned claim is only intent. Retry Stop before either pending
        // branch, independently of whether a handoff receipt was written.
        const retryStop = observed.executionState === "pending" && Boolean(identity.pendingInterruptReason?.trim());
        const admission = retryStop
          ? await retryPendingStopFence(this.env, observed, stillCurrent).catch(() => {
              console.warn("[run/runtime] Pending Stop fence will retry on wake");
              return null;
            })
          : observed;
        if (!admission?.workspaceId || !stillCurrent()) return;
        if (!retryStop && identity.pendingInterruptReason && admission.executionState === "recovery_required") {
          // The timeout claim can outlive a failed append. Replay must not
          // finish it as a failure once Stop owns the terminal decision.
          try {
            if (await confirmStartupStopFence(this.env, admission)) {
              if (!stillCurrent()) return;
              await settleEmptyRuntimeLifecycle({
                store: this.lifecycleStore, identity: settlementIdentity(identity),
                outcome: { type: "interrupted", reason: identity.pendingInterruptReason },
              });
              // Retain the command until a fresh read confirms settlement.
              return;
            }
          } catch {
            console.warn("[run/runtime] Startup Stop confirmation will retry on wake");
            return;
          }
          if (!stillCurrent()) return;
        }
        if (!claimId) {
          // Stop can fence a pending admission before startup records intent.
          // Its durable command permits interruption only, never lease cleanup.
          const reason = identity.pendingInterruptReason;
          if (!reason) return;
          if (admission.executionState !== "settled") {
            if (admission.executionState !== "recovery_required") return;
            try {
              const unclaimed = retryStop || await withTurnAdmissionRepository(this.env, repository =>
                repository.hasRecoveryClaim({ turnId: identity.turnId, runAttemptId: identity.runAttemptId, claimId: null }));
              if (!unclaimed || !stillCurrent()) return;
              const result = await settleFencedNativeLifecycle({
                store: this.lifecycleStore,
                identity: settlementIdentity(identity),
                stopReason: reason,
                readResults: () => this.readWorkerResults(admission),
                stillCurrent,
              });
              if (!("terminalEvent" in result)) return;
            } catch {
              console.warn("[run/runtime] Unclaimed Stop settlement will retry on wake");
              return;
            }
          }
          if (!stillCurrent()) return;
          this.turnRuntimeIdentities.set(identity.turnId, { ...identity, pendingInterruptReason: undefined });
          retired = true;
          return;
        }
        const scope = {
          turnId: identity.turnId, runAttemptId: identity.runAttemptId, claimId,
          threadId: identity.threadId, runId: identity.runId, sessionId: identity.sessionId,
          userId: admission.userId, workspaceId: admission.workspaceId,
        };
        const handoff = new StartupHandoff(this.env, this.ctx.storage);
        if (admission.executionState === "settled") {
          // Terminal history does not prove that a rolled-back grant was freed.
          if (cleanupAttempts >= 32 || this.turnRuntimeIdentities.get(identity.turnId) !== identity) return;
          cleanupAttempts++;
          const cleared = await handoff.retireClosed(scope);
          if (!cleared || this.turnRuntimeIdentities.get(identity.turnId) !== identity) return;
          this.turnRuntimeIdentities.set(identity.turnId, {
            ...identity, plannedExecutionClaimId: undefined, pendingInterruptReason: undefined, preparing: undefined,
          });
          retired = true;
          return;
        }
        if (admission.executionState === "pending") {
          if (!identity.preparing) return;
          // A wake may complete rollback settlement, never resume execution.
          try {
            const repaired = await handoff.reconcilePending(scope);
            if (repaired?.status !== "rolled_back") return;
          } catch {
            console.warn("[run/admission] Startup handoff reconciliation remains unresolved");
            return;
          }
        }
        if (admission.executionState === "running" || admission.executionState === "pending") {
          // An expired lease or a missing registry entry cannot authorize
          // takeover. Fence the exact claim and leave physical closure unknown.
          const fenced = await withTurnAdmissionRepository(this.env, repository =>
            repository.markRecoveryRequired({ turnId: identity.turnId, claimId }));
          if (!fenced) return;
          await this.recordRuntimeFailure(identity, "reconciliation", "owner_missing");
        } else if (admission.executionState === "recovery_required" && identity.preparing) {
          // A previous wake may have fenced this claim and stopped before
          // append. Never infer ownership from the recovery state alone.
          const attempt = { turnId: identity.turnId, runAttemptId: identity.runAttemptId };
          const exact = await withTurnAdmissionRepository(this.env, repository =>
            repository.hasRecoveryClaim({ ...attempt, claimId }));
          if (!exact) {
            // Only a persisted Stop may settle a fence with no committed claim.
            // Failed disposal stays retryable even if interruption succeeds.
            if (!identity.pendingInterruptReason || !await withTurnAdmissionRepository(this.env, repository =>
              repository.hasRecoveryClaim({ ...attempt, claimId: null }))) return;
            if (cleanupAttempts < 32) {
              cleanupAttempts++;
              await handoff.retireClosed(scope);
            }
          }
        }

        if (!identity.preparing) {
          // A Stop may itself have woken this DO. Let its handler persist the
          // command before classifying owner loss on an authorized replay.
          if (!identity.pendingInterruptReason && replayTurnId !== identity.turnId) return;
          try {
            const result = await settleFencedNativeLifecycle({
              store: this.lifecycleStore,
              identity: settlementIdentity(identity),
              stopReason: identity.pendingInterruptReason,
              readResults: () => this.readWorkerResults(admission, claimId),
              stillCurrent: () => this.turnRuntimeIdentities.get(identity.turnId) === identity,
            });
            if (result.status === "append_conflict") throw new Error("Worker settlement not confirmed");
          } catch {
            // Keep replay and Stop available. Retry from durable history on the
            // next read, including after an ambiguous append or interrupted wake.
            console.warn("[run/runtime] Fenced worker settlement unresolved");
          }
          return;
        }
        // The persisted preparing marker and exact SQL claim survive an
        // ambiguous append. Keep both until canonical terminal confirmation.
        const current = this.turnRuntimeIdentities.get(identity.turnId);
        if (current?.plannedExecutionClaimId !== claimId || !current.preparing) return;
        try {
          const result = await settleEmptyRuntimeLifecycle({
            store: this.lifecycleStore,
            identity: settlementIdentity(current),
            outcome: current.pendingInterruptReason
              ? { type: "interrupted", reason: current.pendingInterruptReason }
              : { type: "failed", failure: {
                  code: "workspace_prepare_failed", retryable: false, correlationId: null, details: null,
                  message: "Cloud workspace setup stopped before the agent started. Check the environment and start a new task.",
                } },
          });
          if (result.status !== "settled" && result.status !== "terminal_exists")
            console.warn("[run/runtime] Preparation settlement remains unconfirmed");
        } catch {
          console.warn("[run/runtime] Preparation settlement will retry on wake");
        }
      });
    }
    if (retired) await this.persistTurnToRunMap();
  }

  async handleStartupSettlement(request: Request): Promise<Response> {
    const parsed = StartupSettlement.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return runEngineErrorResponse(request, this.env, "Invalid settlement scope", 400);
    const status = await this.settleStartup(parsed.data);
    return runEngineJsonResponse(request, this.env, { status });
  }

  /** Both original preparation failures and replay enter here. Never wait
   * behind an executor or recursively acquire a lock from a queue callback. */
  async settleStartup(input: StartupSettlement): Promise<SettlementStatus> {
    const { identity, userId, runId, sessionId, clientMessageId } = input;
    const { turnId, workspaceId } = identity;
    if (runIdFromTurnId(turnId) !== runId ||
        this.ctx.id.toString() !== this.env.RUN_ENGINE_RUNTIME.idFromName(runId).toString() ||
        this.turnCommands.hasQueuedOrActiveRun(turnId)) return "deferred";
    return this.turnCommands.run<SettlementStatus>(turnId, async () => {
      if (this.reconcilingRuns.has(runId) || this.withExecutionLock.hasQueuedOrActiveRun(runId))
        return "deferred";
      return this.withExecutionLock<SettlementStatus>(runId, async () => {
        await this.ensureTurnToRunMapLoaded();
        const admission = await withTurnAdmissionRepository(this.env, store => store.getByTurnId(turnId));
        const saved = this.turnRuntimeIdentities.get(turnId);
        if (!sameRuntimeAdmission({ ...identity, runId, sessionId, ownerUserId: userId }, admission) ||
            admission.workspaceId !== workspaceId || admission.clientMessageId !== clientMessageId ||
            (saved && (!sameRuntimeAdmission({ ...saved, ownerUserId: saved.ownerUserId ?? userId }, admission) ||
              saved.pendingInterruptReason)) ||
            this.interruptRegistry.hasActiveOwner(turnId) || this.approvalResolutionRegistry.has(turnId) ||
            this.nativeTurnOwners.has(turnId)) return "deferred";
        if (admission.executionState === "settled") return "settled";
        if ("replay" in input) {
          if (input.replay === "timeout") {
            if (admission.executionState !== "pending" || !admission.admittedAt) return "deferred";
            const start = Date.parse(admission.admittedAt);
            const policy = buildAdmissionPolicy({ userId, workspaceId, threadId: identity.threadId,
              runAttemptId: identity.runAttemptId }, this.env);
            if (!Number.isFinite(start) || Date.now() < start + policy.leaseTtlSeconds * 1_000)
              return "deferred";
          } else if (admission.executionState !== "recovery_required") return "deferred";
        } else if (admission.executionState !== "pending" && admission.executionState !== "recovery_required") {
          return "deferred";
        }

        const settled = await settleUnclaimedStartupFailure({
          env: this.env, userId, sessionId, workspaceId, run: { id: runId }, identity,
          correlationId: crypto.randomUUID(),
          ...(admission.executionState === "recovery_required" ? { replay: "confirm" as const } :
            "replay" in input ? { replay: input.replay } :
            { admissionLease: input.admissionLease, publication: input.publication }),
        });
        return settled ? "settled" : "unclaimed";
      });
    });
  }

  async handleLifecycleEventsRequest(request: Request): Promise<Response> {
    const input = parseLifecycleEventsQuery(request);
    if (!input.ok) {
      return runEngineErrorResponse(request, this.env, input.message, 400);
    }

    await this.reconcileRuntimeClaims(input.value.turnId);
    const replay = await this.lifecycleStore.replay({
      ...input.value,
      endAtTail: true,
      waitForChange: new URL(request.url).searchParams.get("waitForChange") === "1",
      signal: request.signal,
    });
    if (this.env.ENVIRONMENT === "development" && new URL(request.url).searchParams.get("diagnostics") === "1") {
      const identity = this.turnRuntimeIdentities.get(input.value.turnId);
      const diagnostic = RuntimeDiagnosticSchema.safeParse(await this.ctx.storage.get("failure:" + input.value.turnId));
      if (identity) {
        const runCache = replay.nextSequence === null
          ? {
              ...await new RunEventRepository(this.createRuntimeState()).inspectSize(identity.runId),
              ...await new RunRepository(this.createRuntimeState()).inspectRecord(identity.runId),
            } : undefined;
        return runEngineJsonResponse(request, this.env, {
          ...replay, runCache,
          diagnostic: diagnostic.success && diagnostic.data.turnId === identity.turnId &&
            diagnostic.data.runAttemptId === identity.runAttemptId ? diagnostic.data : undefined,
        });
      }
    }
    return runEngineJsonResponse(request, this.env, replay);
  }

  async handleTurnDiffRequest(request: Request): Promise<Response> {
    const input = parseTurnDiffQuery(request);
    if (!input.ok) {
      return runEngineErrorResponse(request, this.env, input.message, 400);
    }

    const userId = request.headers.get(HOSTED_TURN_DIFF_OWNER_HEADER);
    if (!userId) {
      return runEngineErrorResponse(request, this.env, "Turn not found", 404);
    }
    try {
      const result = await readLatestTurnDiff(
        this.env,
        this.lifecycleStore,
        userId,
        input.value.turnId,
      );
      return result
        ? runEngineJsonResponse(request, this.env, result)
        : runEngineErrorResponse(request, this.env, "Turn not found", 404);
    } catch {
      return runEngineErrorResponse(request, this.env, "Saved turn diff is unavailable", 503);
    }
  }

  async handleSummaryRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const runIdRaw = url.searchParams.get("runId");

    if (!runIdRaw) {
      return runEngineErrorResponse(
        request,
        this.env,
        "runId is required",
        400,
      );
    }

    let runId: string;
    try {
      runId = validateWithSchema<string>(
        runIdRaw.trim(),
        RunIdSchema,
        "run-summary",
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid runId", 400);
    }

    const runtimeState = this.createRuntimeState();
    const runRepo = new RunRepository(runtimeState);
    const eventRepo = new RunEventRepository(runtimeState);
    const approvalStore = new PermissionApprovalStore(runtimeState, runId);

    const run = await runRepo.getById(runId);
    const events = await eventRepo.getByRun(runId);
    const pendingApproval = await approvalStore.getPendingRequest();
    const summary = projectRunSummaryFromEvents(
      runId,
      run?.status ?? null,
      events,
    );

    return runEngineJsonResponse(request, this.env, {
      ...summary,
      terminalState: run?.metadata.terminalState ?? null,
      terminalMessage: run?.metadata.terminalMessage ?? null,
      planArtifact: run?.metadata.planArtifact ?? null,
      permissionContext: run?.metadata.permissionContext ?? null,
      pendingApproval,
    });
  }

  async handleEventsRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const runIdRaw = url.searchParams.get("runId");

    if (!runIdRaw) {
      return runEngineErrorResponse(
        request,
        this.env,
        "runId is required",
        400,
      );
    }

    let runId: string;
    try {
      runId = validateWithSchema<string>(
        runIdRaw.trim(),
        RunIdSchema,
        "run-events",
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid runId", 400);
    }

    const runtimeState = this.createRuntimeState();
    const eventRepo = new RunEventRepository(runtimeState);
    const events = await eventRepo.getByRun(runId);
    return withRunEngineHeaders(
      request,
      this.env,
      this.buildEventsResponse(events, runId),
    );
  }

  async handleActivityRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const runIdRaw = url.searchParams.get("runId");

    if (!runIdRaw) {
      return runEngineErrorResponse(
        request,
        this.env,
        "runId is required",
        400,
      );
    }

    let runId: string;
    try {
      runId = validateWithSchema<string>(
        runIdRaw.trim(),
        RunIdSchema,
        "run-activity",
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid runId", 400);
    }

    const runtimeState = this.createRuntimeState();
    const runRepo = new RunRepository(runtimeState);
    const eventRepo = new RunEventRepository(runtimeState);
    const run = await runRepo.getById(runId);
    const events = await eventRepo.getByRun(runId);
    const activity = projectRunActivityFeed({ runId, run, events });

    return runEngineJsonResponse(request, this.env, activity);
  }

  async handleInterruptRequest(request: Request): Promise<Response> {
    let payload: RunInterruptRequest;
    try {
      const body = await parseRequestBody(request, "run-interrupt");
      const validated = validateWithSchema<RunInterruptRequest>(
        body,
        RunInterruptRequestSchema,
        "run-interrupt",
      );
      payload = validated;
    } catch {
      return runEngineErrorResponse(
        request,
        this.env,
        "Invalid interrupt payload",
        400,
      );
    }

    return this.turnCommands.run(payload.turnId, () => this.interruptTurn(request, payload));
  }

  private async interruptTurn(request: Request, payload: RunInterruptRequest): Promise<Response> {
    const store = this.lifecycleStore;
    const admission = await withTurnAdmissionRepository(
      this.env,
      (repository) => repository.getByTurnId(payload.turnId),
    );
    if (
      !admission ||
      admission.state !== "admitted" ||
      admission.runId !== payload.runId ||
      admission.sessionId !== payload.sessionId ||
      admission.workspaceId !== payload.workspaceId ||
      admission.threadId !== payload.threadId ||
      admission.turnId !== payload.turnId ||
      admission.runAttemptId !== payload.runAttemptId
    ) {
      return runEngineErrorResponse(
        request,
        this.env,
        "Interrupt identity does not match the durable admitted turn",
        409,
      );
    }

    const replayEvents = await readAllLifecycleEvents(store, payload.turnId);
    const terminalEvent = replayEvents.find(isTerminalLifecycleEvent);
    if (terminalEvent) {
      return runEngineJsonResponse(request, this.env, {
        runId: payload.runId,
        accepted: false,
        status: "settled",
        terminalEvent,
      });
    }

    await this.ensureTurnToRunMapLoaded();
    const { reason: _reason, ...interruptIdentity } = payload;
    const durableIdentity: TurnRuntimeIdentity = {
      ...interruptIdentity, ownerUserId: admission.userId,
      ...(admission.revisionOfTurnId ? { revisionOfTurnId: TurnIdSchema.parse(admission.revisionOfTurnId) } : {}),
      ...(admission.continuationOfTurnId ? { continuationOfTurnId: TurnIdSchema.parse(admission.continuationOfTurnId) } : {}),
      ...(admission.originalPromptId ? { originalPromptId: admission.originalPromptId } : {}),
    };
    const storedIdentity = this.turnRuntimeIdentities.get(payload.turnId);
    if (storedIdentity && !sameRuntimeAdmission({ ...storedIdentity, ownerUserId: storedIdentity.ownerUserId ?? admission.userId }, admission))
      return runEngineErrorResponse(request, this.env, "Interrupt scope does not match its runtime owner", 409);
    // Publishing this identity invalidates an in-flight recovery candidate.
    // Remember the overlap even if recovery exits during the durable write.
    const displacedRecovery = this.reconcilingRuns.has(payload.runId);
    await this.mapTurnToRun(payload.turnId, payload.runId, {
      ...(storedIdentity ?? durableIdentity), ownerUserId: admission.userId, pendingInterruptReason: payload.reason,
    });

    const overlapsRecovery = displacedRecovery || this.reconcilingRuns.has(payload.runId);
    const acknowledgement = acknowledgePersistedNativeStop({
      admission,
      hasActiveOriginal: () => this.interruptRegistry.hasActiveOwner(payload.turnId) || this.approvalResolutionRegistry.has(payload.turnId),
      requestOriginalStop: () => this.interruptRegistry.request(payload.turnId, payload.reason),
      hasQueuedOrActiveExecution: () => !overlapsRecovery && this.withExecutionLock.hasQueuedOrActiveRun(payload.runId),
      underRunLock: operation => this.withExecutionLock(payload.runId, operation),
      readAdmission: () => withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(payload.turnId)),
      readTerminal: async () => (await readAllLifecycleEvents(store, payload.turnId)).find(isTerminalLifecycleEvent),
      markRecoveryRequired: current => withTurnAdmissionRepository(this.env, repository =>
        repository.markRecoveryRequiredForUnownedStop(unownedStopScope(current))),
      interruptFenced: async () => {
        const result = await settleFencedNativeLifecycle({
          store,
          identity: settlementIdentity(durableIdentity),
          stopReason: payload.reason,
          readResults: () => this.readWorkerResults(admission),
        });
        return "terminalEvent" in result ? result.terminalEvent : undefined;
      },
      reportUnresolved: () => console.warn(formatDiagnosticLogLine("run/runtime", "persisted-stop-delivery-unresolved", {
        runId: payload.runId, turnId: payload.turnId,
      })),
    });
    // Retain the same queued Stop through disconnect. It rechecks the exact
    // admission and terminal winner under the run lock before settling.
    if (overlapsRecovery) this.ctx.waitUntil(acknowledgement);
    const receipt = await acknowledgement;
    return runEngineJsonResponse(request, this.env, {
      runId: payload.runId,
      accepted: receipt.status === "interrupt_requested",
      ...receipt,
    });
  }

  async handleThreadInputSteerRequest(request: Request): Promise<Response> {
    let payload: z.infer<typeof RuntimeThreadInputRequestSchema>;
    try {
      payload = RuntimeThreadInputRequestSchema.parse(
        await parseRequestBody(request, "thread-input-steer"),
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid thread input", 400);
    }

    const admission = await withTurnAdmissionRepository(this.env, (repository) =>
      repository.getByTurnId(payload.turnId),
    );
    if (
      !admission || admission.state !== "admitted" ||
      admission.sessionId !== payload.sessionId || admission.userId !== payload.userId ||
      admission.runId !== payload.runId || admission.workspaceId !== payload.workspaceId ||
      admission.threadId !== payload.threadId || admission.runAttemptId !== payload.runAttemptId
    ) {
      return runEngineErrorResponse(request, this.env, "Steering identity does not match the admitted turn", 409, "target_superseded");
    }

    const history = await readAllLifecycleEvents(this.lifecycleStore, payload.turnId);
    const priorAcceptance = history.find((event) =>
      event.type === "turn.input.accepted" && event.payload.inputId === payload.inputId,
    );
    if (priorAcceptance?.type === "turn.input.accepted") {
      return runEngineJsonResponse(request, this.env, {
        status: "accepted",
        inputId: payload.inputId,
        clientInputId: payload.clientInputId,
        transcriptMessageId: payload.transcriptMessageId,
        targetTurnId: payload.turnId,
        targetRunAttemptId: payload.runAttemptId,
        acceptedSequence: priorAcceptance.sequence,
      });
    }

    if (!this.threadInputRegistry.has(payload.turnId)) {
      return runEngineErrorResponse(request, this.env, "Turn has no live input owner", 409, "turn_not_active");
    }
    const images = payload.mediaRefs.map((ref) => ref);
    const providerImages = [];
    if (images.length > 0) {
      if (!this.env.EDIT_ARTIFACTS) {
        return runEngineErrorResponse(request, this.env, "Chat image storage is unavailable", 503);
      }
      const mediaStore = new ChatMediaStore(this.env.EDIT_ARTIFACTS, resolveChatImageSettings(this.env));
      for (const ref of images) {
        providerImages.push(await mediaStore.getProviderImage({
          userId: payload.userId,
          sessionId: payload.sessionId,
          ref,
        }));
      }
    }
    const message = {
      role: "user",
      content: [
        ...(payload.text.trim() ? [{ type: "text", text: payload.text }] : []),
        ...providerImages,
      ],
    } as CoreMessage;
    let acceptedSequence: number;
    try {
      acceptedSequence = await this.threadInputRegistry.accept({
        turnId: payload.turnId,
        inputId: payload.inputId,
        clientInputId: payload.clientInputId,
        transcriptMessageId: payload.transcriptMessageId,
        message,
      });
    } catch {
      // Only the explicit owner check above proves a terminal/owner conflict.
      // Append and storage errors can happen after durable inbox admission, so
      // callers must retain the row and reconcile it by input ID.
      return runEngineErrorResponse(request, this.env, "Steering outcome is being reconciled", 503, "THREAD_INPUT_OUTCOME_UNKNOWN");
    }
    return runEngineJsonResponse(request, this.env, {
      status: "accepted",
      inputId: payload.inputId,
      clientInputId: payload.clientInputId,
      transcriptMessageId: payload.transcriptMessageId,
      targetTurnId: payload.turnId,
      targetRunAttemptId: payload.runAttemptId,
      acceptedSequence,
    });
  }

  async handleSubagentRequest(request: Request, command: "interrupt-subagent" | "message-subagent"): Promise<Response> {
    let payload: z.infer<typeof MessageSubagentParamsSchema> | z.infer<typeof InterruptSubagentParamsSchema>;
    try {
      const body = await parseRequestBody(request, command);
      if (command === "message-subagent") payload = MessageSubagentParamsSchema.parse(body);
      else payload = InterruptSubagentParamsSchema.parse(body);
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid subagent command", 400);
    }
    await this.ensureTurnToRunMapLoaded();
    const identity = this.turnRuntimeIdentities.get(payload.turnId);
    if (!identity || !payload.sessionId || !sameTurnRuntimeIdentity(
      { ...identity, workspaceId: workspaceIdFromExternalId(identity.workspaceId) },
      { ...payload, sessionId: payload.sessionId },
    )) {
      return runEngineErrorResponse(request, this.env, "Turn identity mismatch", 409);
    }
    const owner = this.nativeTurnOwners.get(payload.turnId);
    if ("messageId" in payload) {
      const { text, ...target } = payload;
      return await owner?.messageChild(target.turnId, target.delegationId, target.childTurnId, target.messageId, text)
        ? runEngineJsonResponse(request, this.env, { ...target, accepted: true })
        : runEngineErrorResponse(request, this.env, "This subagent cannot accept messages.", 409);
    }
    const accepted = owner?.interruptChild(payload.turnId, payload.delegationId, payload.childTurnId);
    return accepted ? runEngineJsonResponse(request, this.env, { accepted })
      : runEngineErrorResponse(request, this.env, "This subagent is no longer active.", 409);
  }

  async handleTurnPermissionsRequest(request: Request): Promise<Response> {
    let payload: z.infer<typeof TurnPermissionsParamsSchema>;
    try {
      payload = TurnPermissionsParamsSchema.parse(await parseRequestBody(request, "turn-permissions"));
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid turn permissions request", 400);
    }
    await this.ensureTurnToRunMapLoaded();
    const identity = this.turnRuntimeIdentities.get(payload.turnId);
    if (!identity || !payload.sessionId || !sameTurnRuntimeIdentity(
      { ...identity, workspaceId: workspaceIdFromExternalId(identity.workspaceId) },
      { ...payload, sessionId: payload.sessionId },
    )) {
      return runEngineErrorResponse(request, this.env, "Turn identity mismatch", 409);
    }
    const state = this.nativeTurnOwners.get(payload.turnId)?.turnPermissions(payload.turnId, payload.change);
    return state ? runEngineJsonResponse(request, this.env, state)
      : runEngineErrorResponse(request, this.env, "Refresh the current turn permissions.", 409);
  }

  async handleContextCompactionRequest(request: Request): Promise<Response> {
    let payload: z.infer<typeof CompactTurnRequestSchema>;
    try {
      payload = validateWithSchema(
        await parseRequestBody(request, "context-compaction"),
        CompactTurnRequestSchema,
        "context-compaction",
      );
    } catch {
      return runEngineErrorResponse(
        request,
        this.env,
        "Invalid compact payload",
        400,
      );
    }

    await this.ensureTurnToRunMapLoaded();
    const run = await new RunRepository(this.createRuntimeState()).getById(
      payload.runId,
    );
    const identity = this.turnRuntimeIdentities.get(payload.turnId);
    if (!run || !identity || !sameTurnRuntimeIdentity(identity, payload)) {
      return runEngineErrorResponse(
        request,
        this.env,
        "Context compaction identity does not match the active run",
        409,
      );
    }
    const replayEvents = await readAllLifecycleEvents(
      this.lifecycleStore,
      payload.turnId,
    );
    const terminalEvent = replayEvents.find(isTerminalLifecycleEvent);
    if (terminalEvent) {
      return runEngineJsonResponse(
        request,
        this.env,
        CompactTurnResponseSchema.parse({
          turnId: payload.turnId,
          accepted: false,
          status: "failed",
          itemId: null,
          error: "Turn is already settled",
        }),
        409,
      );
    }
    if (!this.contextCompactionRegistry.has(payload.turnId)) {
      return runEngineJsonResponse(
        request,
        this.env,
        CompactTurnResponseSchema.parse({
          turnId: payload.turnId,
          accepted: false,
          status: "unsupported",
          itemId: null,
          error: "The active runtime is not ready for context compaction",
        }),
        409,
      );
    }
    try {
      await this.contextCompactionRegistry.request(payload.turnId);
      return runEngineJsonResponse(
        request,
        this.env,
        CompactTurnResponseSchema.parse({
          turnId: payload.turnId,
          accepted: true,
          status: "completed",
          itemId: null,
          error: null,
        }),
      );
    } catch (error) {
      return runEngineJsonResponse(
        request,
        this.env,
        CompactTurnResponseSchema.parse({
          turnId: payload.turnId,
          accepted: false,
          status: "failed",
          itemId: null,
          error:
            error instanceof Error
              ? error.message
              : "Context compaction failed",
        }),
        409,
      );
    }
  }

  async handleApprovalRequest(request: Request): Promise<Response> {
    let payload: z.infer<typeof ApprovalDecisionRequestSchema>;
    try {
      const body = await parseRequestBody(request, "run-approval");
      payload = validateWithSchema(
        body,
        ApprovalDecisionRequestSchema,
        "run-approval",
      );
    } catch {
      return runEngineErrorResponse(
        request,
        this.env,
        "Invalid approval payload",
        400,
      );
    }

    const runtimeState = this.createRuntimeState();
    const runRepo = new RunRepository(runtimeState);
    const run = await runRepo.getById(payload.runId);
    if (!run) {
      return runEngineErrorResponse(request, this.env, "Run not found", 404);
    }

    const approvalStore = new PermissionApprovalStore(
      runtimeState,
      payload.runId,
    );
    const runEventRecorder = new RunEventRecorder(
      new RunEventRepository(runtimeState),
      payload.runId,
      run.sessionId,
      async (event) => {
        await this.persistCanonicalRunEvent(event, "run-approval");
      },
    );

    let decisionResult: Awaited<
      ReturnType<typeof approvalStore.resolveDecision>
    >;
    try {
      decisionResult = await approvalStore.resolveDecision(
        {
          kind: payload.decision,
          requestId: payload.requestId,
        },
        run.metadata.actorUserId,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to resolve approval decision";
      try {
        await runEventRecorder.recordRunProgress(
          RUN_WORKFLOW_STEPS.EXECUTION,
          "Approval decision ignored",
          message,
          "completed",
        );
      } catch (recordError) {
        console.warn(
          `[run/approval] failed to record ignored approval decision: ${sanitizeUnknownError(recordError)}`,
        );
      }
      const status = message.includes("No pending approval request")
        ? 409
        : message.includes("does not match pending request")
          ? 409
          : message.includes("not allowed for this request")
            ? 400
            : message.includes("rejected because it is too broad")
              ? 400
              : message.includes("authenticated user id")
                ? 400
                : 500;
      return runEngineErrorResponse(request, this.env, message, status);
    }

    await runEventRecorder.recordApprovalResolved({
      requestId: decisionResult.request.requestId,
      decision: decisionResult.decision,
      status:
        decisionResult.status === "approved"
          ? "approved"
          : decisionResult.status === "aborted"
            ? "aborted"
            : "denied",
    });

    return runEngineJsonResponse(request, this.env, {
      runId: payload.runId,
      requestId: decisionResult.request.requestId,
      decision: decisionResult.decision,
      status: decisionResult.status,
      persistentRuleId: decisionResult.persistentRuleId ?? null,
      pendingApproval: await approvalStore.getPendingRequest(),
    });
  }

  async handleUserInputResponse(request: Request): Promise<Response> {
    let input: z.infer<typeof SubmitUserInputResponseRequestSchema>;
    let runId: string;
    try {
      const body = await parseRequestBody(request, "lifecycle-user-input");
      if (body && typeof body === "object" && "verifyDispatch" in body) {
        const worker = VerifyWorker.parse(body);
        const { verifyDispatch: dispatch, sessionId, workspaceId } = worker;
        if (dispatch.source.kind === "local") {
          const result = await this.ctx.blockConcurrencyWhile(() =>
            devicePublication(this.env, this.ctx.storage, worker).catch(() => false));
          return runEngineJsonResponse(request, this.env, result, result ? 200 : 409);
        }
        await this.ensureTurnToRunMapLoaded();
        const verify = async () => {
          const identity = this.turnRuntimeIdentities.get(dispatch.turnId);
          if (!identity || !dispatch.review || !dispatch.proposalId || dispatch.source.kind !== "hosted" ||
              identity.ownerUserId !== dispatch.owner || identity.sessionId !== dispatch.source.id ||
              identity.runId !== runIdFromTurnId(dispatch.turnId) || identity.runAttemptId !== dispatch.attemptId ||
              workspaceIdFromExternalId(identity.workspaceId) !== workspaceIdFromExternalId(workspaceId)) return false;
          const owner = { ...identity, userId: userIdFromExternalId(dispatch.owner) };
          const scope = await this.userInputResponses.activeProposal(this.lifecycleStore, identity, dispatch.turnId, dispatch.proposalId);
          if (!scope || this.turnRuntimeIdentities.get(dispatch.turnId)?.pendingInterruptReason ||
              !NativeUserInput.matchesCloudReview(owner, sessionId, workspaceId, dispatch)) return false;
          if (!worker.admission) return true;
          const saved = NativeUserInput.cloudReview(owner, scope,
            { kind: "hosted", account: dispatch.owner, sessionId: identity.sessionId, workspaceId });
          return saved ? publishReviewedPrompt(this.env, worker, saved) : false;
        };
        // The object gate orders Stop. The proposal reservation also covers
        // response handlers already in flight when this gate closes.
        const result = worker.admission
          ? await this.ctx.blockConcurrencyWhile(() => this.userInputResponses
            .withWorkerPublication(dispatch.turnId, dispatch.attemptId, dispatch.proposalId, verify).catch(() => false))
          : await verify();
        return runEngineJsonResponse(request, this.env, result, result ? 200 : 409);
      }
      if (body && typeof body === "object" && "privateReview" in body) {
        const { privateReview, account, workspaceId, sessionId } = z.object({
          privateReview: z.union([PrivateReviewRequestSchema, PrivateChatRequestSchema]), account: z.string().min(1),
          workspaceId: BrainWorkspaceIdSchema, sessionId: z.string().uuid(),
        }).strict().parse(body);
        await this.ensureTurnToRunMapLoaded();
        const identity = this.turnRuntimeIdentities.get(privateReview.turnId);
        if (!identity || identity.ownerUserId !== account || identity.sessionId !== sessionId ||
            identity.runId !== runIdFromTurnId(privateReview.turnId) ||
            workspaceIdFromExternalId(workspaceId) !== workspaceIdFromExternalId(identity.workspaceId))
          return runEngineErrorResponse(request, this.env, "Turn not found", 404);
        if (privateReview.review === "chat") {
          const result = !identity.pendingInterruptReason && this.nativeTurnOwners.has(privateReview.turnId) &&
            privateReview.action === "send_message_to_chat" &&
            NativeUserInput.claimChat({
              ...identity, workspaceId: workspaceIdFromExternalId(workspaceId), userId: userIdFromExternalId(account),
            }, privateReview);
          if (!result) return runEngineErrorResponse(request, this.env, "Chat unavailable", 409);
          const response = runEngineJsonResponse(request, this.env, result);
          response.headers.set("Cache-Control", "private, no-store");
          return response;
        }
        const result = NativeUserInput.cloudReview({ ...identity, userId: userIdFromExternalId(account) },
          privateReview, { kind: "hosted", account, sessionId, workspaceId });
        return result ? runEngineJsonResponse(request, this.env, await withAdmissionEvidence(this.env, result)) :
          runEngineErrorResponse(request, this.env, "This proposal is unavailable", 409);
      }
      input = SubmitUserInputResponseRequestSchema.parse(body);
      runId = runIdFromTurnId(input.turnId);
    } catch (error) {
      if (isDomainError(error) && error.code === "CLOUD_ADMISSION_UNAVAILABLE")
        return runEngineErrorResponse(request, this.env, error.message, error.status, error.code);
      return runEngineErrorResponse(request, this.env, "Invalid question response", 400);
    }
    await this.ensureTurnToRunMapLoaded();
    const identity = this.turnRuntimeIdentities.get(input.turnId);
    if (!identity?.ownerUserId || identity.runId !== runId ||
        userIdFromExternalId(identity.ownerUserId) !== input.respondedBy) {
      return runEngineErrorResponse(request, this.env, "Turn not found", 404);
    }
    const account = identity.ownerUserId;
    const result = await this.userInputResponses.submit(input, identity, this.lifecycleStore, undefined, async scope => {
      const saved = NativeUserInput.cloudReview({ ...identity, userId: userIdFromExternalId(account) },
        scope, { kind: "hosted", account, sessionId: identity.sessionId, workspaceId: identity.workspaceId });
      if (!saved || this.turnRuntimeIdentities.get(input.turnId)?.pendingInterruptReason) return;
      const review = await withAdmissionEvidence(this.env, saved);
      if (this.turnRuntimeIdentities.get(input.turnId) === identity) return review;
    });
    if (result.ok) return runEngineJsonResponse(request, this.env, result.event);
    return runEngineJsonResponse(request, this.env, {
      code: result.status === 409 ? "conflict" : result.status === 400 ? "validation_failed" : "worker_unavailable",
      message: result.message,
      retryable: result.status === 502,
      details: null,
      correlationId: null,
    } satisfies ProtocolError, result.status);
  }

  async handleWorkerApprovalRead(request: Request): Promise<Response> {
    const parsed = z.object({ scope: WorkerApprovalScopeSchema, ownerUserId: z.string().min(1) })
      .strict().safeParse(await request.json().catch(() => null));
    if (!parsed.success) return runEngineErrorResponse(request, this.env, "Invalid review request", 400);
    const { scope, ownerUserId } = parsed.data;
    await this.ensureTurnToRunMapLoaded();
    const identity = this.turnRuntimeIdentities.get(scope.turnId);
    if (!identity || identity.ownerUserId !== ownerUserId || scope.userId !== userIdFromExternalId(ownerUserId) ||
        identity.workspaceId == null || workspaceIdFromExternalId(identity.workspaceId) !== scope.workspaceId ||
        identity.runId !== this.turnToRunMap.get(scope.turnId) || identity.threadId !== scope.threadId ||
        identity.runAttemptId !== scope.runAttemptId || !this.approvalResolutionRegistry.has(scope.turnId))
      return runEngineErrorResponse(request, this.env, "Worker review unavailable", 404);
    const review = this.nativeTurnOwners.get(scope.turnId)?.readWorkerApproval(scope);
    if (!review) return runEngineErrorResponse(request, this.env, "Worker review expired", 409);
    const response = runEngineJsonResponse(request, this.env, review);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  async handleLifecycleApprovalRequest(request: Request): Promise<Response> {
    let payload: z.infer<typeof LifecycleApprovalDecisionRequestSchema>;
    try {
      const body = await parseRequestBody(request, "lifecycle-approval");
      payload = validateWithSchema(
        body,
        LifecycleApprovalDecisionRequestSchema,
        "lifecycle-approval",
      );
    } catch {
      return runEngineErrorResponse(
        request,
        this.env,
        "Invalid lifecycle approval payload",
        400,
      );
    }

    await this.ensureTurnToRunMapLoaded();

    const runId = this.turnToRunMap.get(payload.turnId);
    if (!runId) {
      return runEngineErrorResponse(
        request,
        this.env,
        "Run not found for turnId",
        404,
      );
    }
    const runtimeState = this.createRuntimeState();
    const runRepo = new RunRepository(runtimeState);
    const run = await runRepo.getById(runId);
    if (!run) {
      return runEngineErrorResponse(request, this.env, "Run not found", 404);
    }

    const lifecycleStore = this.lifecycleStore;
    const lifecycleApproval = await findLifecycleApprovalEvents(
      lifecycleStore,
      payload.turnId,
      payload.approvalId,
    );
    const grantScope = payload.grantScope === "once" ? undefined : payload.grantScope;
    if (lifecycleApproval.decided) {
      if (
        !isMatchingLifecycleApprovalDecision(
          lifecycleApproval.decided,
          payload.decision,
          grantScope,
        )
      ) {
        return runEngineErrorResponse(
          request,
          this.env,
          "Approval request was already resolved differently.",
          409,
        );
      }
      return runEngineJsonResponse(
        request,
        this.env,
        lifecycleApproval.decided,
      );
    }

    // The durable admission owns the actor. Never accept a client-selected
    // identity or create a reusable grant for legacy turns without an owner.
    const identity = this.turnRuntimeIdentities.get(payload.turnId);
    const decidedBy = identity?.ownerUserId && identity.runId === runId
      ? userIdFromExternalId(identity.ownerUserId) : null;
    if (payload.decidedBy != null && payload.decidedBy !== decidedBy) {
      return runEngineErrorResponse(request, this.env, "Approval owner changed.", 409);
    }
    if (grantScope) {
      if (
        !lifecycleApproval.requested ||
        !identity || !decidedBy ||
        identity.threadId !== lifecycleApproval.requested.threadId ||
        identity.runAttemptId !== lifecycleApproval.requested.runAttemptId ||
        !isMatchingInChatGrantRequest(
          grantScope,
          lifecycleApproval.requested,
          workspaceIdFromExternalId(identity.workspaceId),
        )
      ) {
        return runEngineErrorResponse(
          request,
          this.env,
          "This approval request does not allow that scope.",
          409,
        );
      }
    }

    if (!this.approvalResolutionRegistry.has(payload.turnId)) {
      return runEngineErrorResponse(
        request,
        this.env,
        "Approval cannot be resolved because its runtime turn is no longer active.",
        409,
      );
    }

    const metadata = lifecycleApproval.requested?.payload.metadata;
    const marker = metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata.workerReview : undefined;
    // Only a live kernel-owned request can take the private route. It has no
    // legacy allowance to read, consume or persist.
    if (marker !== undefined) {
      const scope = WorkerApprovalScopeSchema.safeParse(marker);
      if (!scope.success || !identity?.ownerUserId || identity.ownerUserId !== payload.ownerUserId ||
          scope.data.userId !== decidedBy || scope.data.threadId !== identity.threadId ||
          scope.data.workspaceId !== workspaceIdFromExternalId(identity.workspaceId) ||
          scope.data.runAttemptId !== identity.runAttemptId || scope.data.turnId !== payload.turnId ||
          scope.data.approvalId !== payload.approvalId || scope.data.itemId !== lifecycleApproval.requested?.itemId ||
          grantScope || !this.nativeTurnOwners.get(payload.turnId)?.readWorkerApproval(scope.data))
        return runEngineErrorResponse(request, this.env, "Worker review expired", 409);
    }
    const approvalStore = marker === undefined ? new PermissionApprovalStore(runtimeState, runId) : undefined;
    const pendingApproval = await approvalStore?.getPendingRequest();
    if (approvalStore && pendingApproval?.requestId !== payload.approvalId) {
      return runEngineErrorResponse(
        request,
        this.env,
        "No matching pending approval request",
        409,
      );
    }

    let delivered: boolean;
    try {
      delivered = await this.approvalResolutionRegistry.resolve(
        payload.turnId,
        payload.approvalId,
        {
          decision: payload.decision,
          workerReviewId: payload.workerReviewId,
          grantScope,
          decidedBy,
          reason: payload.reason ?? null,
        },
      );
    } catch (error) {
      return runEngineErrorResponse(
        request,
        this.env,
        error instanceof Error
          ? error.message
          : "Approval decision could not be delivered to the active runtime turn.",
        409,
      );
    }
    if (!delivered) {
      return runEngineErrorResponse(
        request,
        this.env,
        "Approval decision could not be delivered to the active runtime turn.",
        409,
      );
    }

    // RuntimeKernel owns canonical approval settlement. Persist the legacy
    // permission allowance only after the kernel has appended approval.decided
    // and woken its active loop; writing it first races the wait port and can
    // settle the turn before the canonical resolver receives the decision.
    try {
      await approvalStore?.resolveDecision(
        {
          kind: mapLifecycleApprovalDecision(payload.decision),
          requestId: payload.approvalId,
        },
        run.metadata.actorUserId,
      );
    } catch (error) {
      return runEngineErrorResponse(
        request,
        this.env,
        error instanceof Error
          ? error.message
          : "Unable to persist lifecycle approval decision",
        mapApprovalResolutionErrorStatus(error),
      );
    }

    const decided = (
      await findLifecycleApprovalEvents(
        lifecycleStore,
        payload.turnId,
        payload.approvalId,
      )
    ).decided;
    if (!decided) {
      return runEngineErrorResponse(
        request,
        this.env,
        "The active runtime accepted the approval but did not append its lifecycle decision event.",
        500,
      );
    }
    return runEngineJsonResponse(request, this.env, decided);
  }

  async handleRuntimeDebugRequest(request: Request): Promise<Response> {
    return runEngineJsonResponse(
      request,
      this.env,
      buildRunEngineRuntimeDebugPayload(this.env),
    );
  }

  async handleTurnStartRequest(request: Request): Promise<Response> {
    try {
      const body = await parseRequestBody(request);
      const input = validateWithSchema<
        z.infer<typeof TurnScopeBootstrapRequestSchema>
      >(body, TurnScopeBootstrapRequestSchema);
      const workspaceId = BrainWorkspaceIdSchema.parse(input.workspaceId);

      return await this.withExecutionLock(input.runId, async () => {
        await this.ensureTurnToRunMapLoaded();

        const existingScopes = [...this.turnRuntimeIdentities.values()].filter(
          (candidate) =>
            candidate.runId === input.runId &&
            candidate.sessionId === input.sessionId &&
            candidate.workspaceId === workspaceId,
        );
        const requestedTurnId = input.clientMessageId
          ? (input.admittedIdentity?.turnId ?? null)
          : null;
        const admittedIdentity = input.admittedIdentity;
        if (
          !input.clientMessageId ||
          !admittedIdentity ||
          admittedIdentity.workspaceId !== workspaceId ||
          (input.revisionOfTurnId ?? undefined) !==
            admittedIdentity.revisionOfTurnId
        ) {
          return runEngineErrorResponse(
            request,
            this.env,
            "A durable turn admission identity is required before runtime scope import.",
            409,
            "TURN_ADMISSION_REQUIRED",
          );
        }
        const existing = requestedTurnId
          ? this.turnRuntimeIdentities.get(requestedTurnId)
          : existingScopes.at(-1);
        if (existing) {
          const sessionMatch =
            !input.sessionId || existing.sessionId === input.sessionId;
          const workspaceMatch =
            !input.workspaceId ||
            existing.workspaceId === input.workspaceId ||
            // Brain's workspace scope may be a UUID; tolerate the server-owned
            // workspaceId when the caller-supplied scope is absent or empty.
            !input.workspaceId.trim();
          const identityMatch =
            existing.turnId === admittedIdentity.turnId &&
            existing.threadId === admittedIdentity.threadId &&
            existing.runAttemptId === admittedIdentity.runAttemptId &&
            existing.revisionOfTurnId === admittedIdentity.revisionOfTurnId;
          if (!sessionMatch || !workspaceMatch || !identityMatch) {
            if (requestedTurnId) {
              return runEngineErrorResponse(
                request,
                this.env,
                "A turn with this client message already exists for a different session or workspace.",
                409,
                "CLIENT_MESSAGE_ID_CONFLICT",
              );
            }
            return runEngineErrorResponse(
              request,
              this.env,
              "Turn scope identity does not match the active session or workspace.",
              409,
              "TURN_SCOPE_CONFLICT",
            );
          }
          return runEngineJsonResponse(
            request,
            this.env,
            TurnScopeBootstrapSchema.parse({
              workspaceId: existing.workspaceId,
              threadId: existing.threadId,
              turnId: existing.turnId,
              runAttemptId: existing.runAttemptId,
              ...(existing.revisionOfTurnId
                ? { revisionOfTurnId: existing.revisionOfTurnId }
                : {}),
            }),
            200,
          );
        }

        const identity = TurnScopeBootstrapSchema.parse(admittedIdentity);
        await this.mapTurnToRun(identity.turnId, input.runId, {
          ...identity,
          runId: input.runId,
          sessionId: input.sessionId,
          ownerUserId: input.userId,
        });
        return runEngineJsonResponse(
          request,
          this.env,
          identity,
          existing ? 200 : 201,
        );
      });
    } catch (error: unknown) {
      if (isDomainError(error)) {
        const { status, code, message, metadata } = mapDomainErrorToHttp(error);
        return runEngineErrorResponse(
          request,
          this.env,
          message,
          status,
          code,
          metadata,
        );
      }
      return runEngineErrorResponse(
        request,
        this.env,
        "Failed to persist the server-owned turn bootstrap",
        500,
        "TURN_BOOTSTRAP_FAILED",
      );
    }
  }

  async handleWorkspaceScopeRequest(request: Request): Promise<Response> {
    const runIdRaw = new URL(request.url).searchParams.get("runId");
    if (!runIdRaw) {
      return runEngineErrorResponse(
        request,
        this.env,
        "runId is required",
        400,
      );
    }

    let runId: string;
    try {
      runId = validateWithSchema<string>(
        runIdRaw.trim(),
        RunIdSchema,
        "workspace-scope",
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid runId", 400);
    }

    await this.ensureTurnToRunMapLoaded();
    const identity = [...this.turnRuntimeIdentities.values()]
      .reverse()
      .find((candidate) => candidate.runId === runId);
    if (!identity) {
      return runEngineErrorResponse(
        request,
        this.env,
        "A server-issued turn scope is required before Git execution",
        428,
        "TURN_SCOPE_REQUIRED",
      );
    }

    try {
      const checkout = await (
        this.dependencies.taskCheckoutScopeResolver ??
        new TaskCheckoutExecutionOrchestrator(this.env)
      ).resolveActiveCheckout(identity, `workspace-scope:${runId}`);
      return runEngineJsonResponse(
        request,
        this.env,
        RuntimeWorkspaceScopeResponseSchema.parse({
          ...identity,
          root: checkout.filesystemRoot,
        }),
      );
    } catch (error: unknown) {
      if (isDomainError(error)) {
        const { status, code, message, metadata } = mapDomainErrorToHttp(error);
        return runEngineErrorResponse(
          request,
          this.env,
          message,
          status,
          code,
          metadata,
        );
      }
      throw error;
    }
  }

  async handleTurnScopeRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const runIdRaw = url.searchParams.get("runId");
    const sessionId = url.searchParams.get("sessionId");
    if (!runIdRaw || !sessionId?.trim()) {
      return runEngineErrorResponse(
        request,
        this.env,
        "runId and sessionId are required",
        400,
        "TURN_SCOPE_QUERY_INVALID",
      );
    }

    let runId: string;
    try {
      runId = validateWithSchema<string>(
        runIdRaw.trim(),
        RunIdSchema,
        "turn-scope",
      );
    } catch {
      return runEngineErrorResponse(request, this.env, "Invalid runId", 400);
    }

    await this.ensureTurnToRunMapLoaded();
    const identity = [...this.turnRuntimeIdentities.values()]
      .reverse()
      .find(
        (candidate) =>
          candidate.runId === runId && candidate.sessionId === sessionId.trim(),
      );
    if (!identity) {
      return runEngineErrorResponse(
        request,
        this.env,
        "No server-issued turn scope exists for this session and run",
        404,
        "TURN_SCOPE_NOT_FOUND",
      );
    }

    return runEngineJsonResponse(
      request,
      this.env,
      TurnScopeBootstrapSchema.parse({
        workspaceId: identity.workspaceId,
        threadId: identity.threadId,
        turnId: identity.turnId,
        runAttemptId: identity.runAttemptId,
      }),
    );
  }

  async handleExecuteRequest(request: Request, observer?: NativeAttemptObserver): Promise<Response> {
    let executionClaim: { turnId: TurnId; claimId: string } | null = null;
    let startupInterruptReason: string | null = null;
    // This original creator has not invoked any resource/provider preparation.
    // Clear the receipt synchronously before handing capability to that owner.
    let preparationCleanup: NativePreparationCleanupReceipt | undefined = { kind: "no_exposure" };
    let retainedOwnerClaimed = false;
    let unusedGrantReleased = false;
    let handoffStarted = false;
    let startupPhase = "provider-binding";
    let startupOwner = false;
    const attemptController = new AbortController();
    let payload: ExecuteRunPayload;
    try {
      payload = await parseExecuteRunRequest(request);
    } catch (error: unknown) {
      if (isDomainError(error)) {
        const { status, code, message, metadata } = mapDomainErrorToHttp(error);
        return runEngineErrorResponse(
          request,
          this.env,
          message,
          status,
          code,
          metadata,
        );
      }
      const message =
        error instanceof Error ? error.message : "Invalid payload";
      return runEngineErrorResponse(request, this.env, message, 400);
    }

    const nativeObserver = observer; // This continuation is the actual Native execution owner.
    const workspaceId = BrainWorkspaceIdSchema.safeParse(payload.workspaceId);
    if (!workspaceId.success) {
      return runEngineErrorResponse(
        request,
        this.env,
        "workspaceId is required",
        400,
      );
    }

    const protectRollback = async (mode: "startup" | "closed" | "defer_closed") => {
      const lease = payload.admissionLease;
      if (!payload.identity || !payload.userId || lease?.created !== true || !lease.generation ||
          lease.leaseId !== runAdmissionLeaseForAttempt(payload.identity.runAttemptId).leaseId) return;
      const claimId = crypto.randomUUID();
      const key = EARLY_ROLLBACK_PREFIX + claimId;
      try {
        const scope = { userId: payload.userId, workspaceId: workspaceId.data,
          threadId: payload.identity.threadId, runAttemptId: payload.identity.runAttemptId };
        const ttl = buildAdmissionPolicy(scope, this.env).leaseTtlSeconds;
        const saved = EarlyRollback.parse({
          identity: payload.identity, userId: payload.userId, workspaceId: workspaceId.data,
          sessionId: payload.sessionId, runId: payload.runId, lease, claimId,
          ...(mode === "startup" ? {} : { retireOnly: true }),
          expiresAt: Date.now() + ttl * 1_000 + 15 * 60_000,
        });
        const protect = () => this.ctx.storage.put(key, saved);
        const protectedReceipt = await protect().catch(protect).then(() => true, () => false);
        const repair = async () => {
          try {
            // Even if both writes failed, a validated, persisted intent
            // can still protect a settlement-only claim.
            return await this.repairEarlyRollback(key, saved, startupOwner);
          } catch (repairError) {
            if (!protectedReceipt) await protect();
            throw repairError;
          }
        };
        // Closed rejections already hold the run lock. An active owner
        // keeps the private receipt for wake without waiting on that lock.
        if (mode === "defer_closed" && protectedReceipt) return;
        return await (mode === "startup" ? this.withExecutionLock(payload.runId, repair) : repair());
      } catch {
        console.warn("[run/admission] Early startup settlement remains unresolved");
      }
    };

    try {
      // Establish the exact admitted startup owner before a queued execution
      // lock can hide Stop. This request never unregisters another owner.
      if (payload.identity && payload.userId) {
        const startupIdentity = TurnScopeBootstrapSchema.parse(payload.identity);
        const candidate = { ...startupIdentity, runId: payload.runId, sessionId: payload.sessionId, ownerUserId: payload.userId };
        const conflict = await this.turnCommands.run(startupIdentity.turnId, async () => {
          const admission = await withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(startupIdentity.turnId));
          if (sameRuntimeAdmission(candidate, admission)) {
            // A queued startup may hold an expired generation. Let its replacement
            // queue behind it without taking over its Stop registration.
            const active = this.interruptRegistry.hasActiveOwner(startupIdentity.turnId);
            if (active && admission.executionState !== "pending") {
              return admission.executionState;
            }
            if (!active && admission.executionState === "pending") {
              this.interruptRegistry.beginStartup(startupIdentity.turnId);
              startupOwner = true;
            }
          }
          return null;
        });
        if (conflict) {
          if (conflict === "settled" || conflict === "recovery_required") await protectRollback("defer_closed");
          return runEngineErrorResponse(request, this.env, "This admitted turn already has an active startup or execution owner.", 409, "TURN_EXECUTION_ALREADY_CLAIMED");
        }
      }
      const trace = parseTraceparent(request.headers.get("traceparent"));
      console.log(
        formatDiagnosticLogLine("run/runtime", "execute-request-accepted", {
          correlationId: payload.correlationId,
          runId: payload.runId,
          sessionId: payload.sessionId,
          providerId: payload.input.providerId ?? null,
          modelId: payload.input.modelId ?? null,
          mode: payload.input.mode,
          messageCount: payload.messages.length,
          toolCount: payload.tools?.length ?? 0,
          traceId: trace?.traceId,
          spanId: trace?.spanId,
        }),
      );
      return await this.withExecutionLock(payload.runId, async () => {
        if (!payload.identity) {
          return runEngineErrorResponse(
            request,
            this.env,
            "A server-issued turn bootstrap is required before execution",
            428,
            "TURN_BOOTSTRAP_REQUIRED",
          );
        }
        const identity = TurnScopeBootstrapSchema.parse(payload.identity);
        await this.ensureTurnToRunMapLoaded();
        let storedIdentity = this.turnRuntimeIdentities.get(identity.turnId);
        let storedRunId = this.turnToRunMap.get(identity.turnId);
        if (!storedIdentity || !storedRunId) {
          const durableAdmission = await withTurnAdmissionRepository(
            this.env,
            (repository) => repository.getByTurnId(identity.turnId),
          );
          // Stop can publish its durable identity during the SQL read.
          // Reuse that mapping instead of replacing its pending command.
          storedIdentity = this.turnRuntimeIdentities.get(identity.turnId);
          storedRunId = this.turnToRunMap.get(identity.turnId);
          if (!storedIdentity &&
            durableAdmission?.state === "admitted" &&
            durableAdmission.userId === payload.userId &&
            durableAdmission.sessionId === payload.sessionId &&
            durableAdmission.runId === payload.runId &&
            durableAdmission.workspaceId === workspaceId.data &&
            durableAdmission.threadId === identity.threadId &&
            durableAdmission.runAttemptId === identity.runAttemptId &&
            durableAdmission.revisionOfTurnId ===
              (identity.revisionOfTurnId ?? null)
          ) {
            storedIdentity = { ...identity, runId: payload.runId, sessionId: payload.sessionId, ownerUserId: payload.userId };
            storedRunId = payload.runId;
            if (durableAdmission.executionState !== "settled" && durableAdmission.executionState !== "recovery_required")
              await this.mapTurnToRun(identity.turnId, payload.runId, storedIdentity);
          }
        }
        if (
          !storedIdentity ||
          storedRunId !== payload.runId ||
          workspaceIdFromExternalId(storedIdentity.workspaceId) !== workspaceIdFromExternalId(workspaceId.data) ||
          storedIdentity.sessionId !== payload.sessionId ||
          (storedIdentity.ownerUserId !== undefined && storedIdentity.ownerUserId !== payload.userId) ||
          storedIdentity.threadId !== identity.threadId ||
          storedIdentity.runAttemptId !== identity.runAttemptId ||
          storedIdentity.revisionOfTurnId !== identity.revisionOfTurnId
        ) {
          return runEngineErrorResponse(
            request,
            this.env,
            "Turn bootstrap identity does not match the authorized execution scope",
            409,
            "TURN_SCOPE_MISMATCH",
          );
        }
        const { turnId, runAttemptId, threadId } = identity;
        if (!payload.userId) {
          return runEngineErrorResponse(
            request,
            this.env,
            "Authenticated user scope is required for execution claim",
            409,
            "RUN_SCOPE_MISMATCH",
          );
        }
        const pendingAdmission = await withTurnAdmissionRepository(this.env, repository => repository.getByTurnId(turnId));
        const recordedIdentity = this.turnRuntimeIdentities.get(turnId) ?? storedIdentity;
        const claimId = recordedIdentity.plannedExecutionClaimId ?? crypto.randomUUID();
        const claimable = sameRuntimeAdmission({ ...recordedIdentity, ownerUserId: payload.userId }, pendingAdmission) && pendingAdmission.executionState === "pending";
        if (claimable && !recordedIdentity.pendingInterruptReason?.trim()) {
          // Persist intent BEFORE the PG claim. A crash on either side can only
          // reconcile this ID; a replay cannot overwrite a live/recovery owner.
          this.turnRuntimeIdentities.set(turnId, TurnRuntimeIdentitySchema.parse({
            ...recordedIdentity, ownerUserId: payload.userId, plannedExecutionClaimId: claimId, preparing: true,
          }));
          await this.persistTurnToRunMap();
        }
        // A failed Stop fence leaves SQL pending. Never hand off a saved
        // Stop, including one published while the intent write awaited I/O.
        if (claimable && this.turnRuntimeIdentities.get(turnId)?.pendingInterruptReason?.trim()) {
          await protectRollback("closed");
          return runEngineErrorResponse(request, this.env, "Stop is pending for this turn.", 409, "TURN_EXECUTION_NOT_CLAIMABLE");
        }
        handoffStarted = claimable;
        const claimResult = claimable ? await new StartupHandoff(this.env, this.ctx.storage).claim({
          turnId, runAttemptId, threadId, claimId, runId: payload.runId,
          sessionId: payload.sessionId, userId: payload.userId, workspaceId: workspaceId.data,
        }, payload.admissionLease, payload.correlationId) : {
          status: !sameRuntimeAdmission({ ...recordedIdentity, ownerUserId: payload.userId }, pendingAdmission) ? "conflict" as const
            : pendingAdmission.executionState === "settled" ? "settled" as const
            : pendingAdmission.executionState === "recovery_required" ? "recovery_required" as const : "already_claimed" as const,
          admission: pendingAdmission,
        };
        if (claimResult.status === "rolled_back") {
          // The repair claim authorizes only canonical no-exposure settlement.
          executionClaim = { turnId, claimId };
          unusedGrantReleased = true;
          startupInterruptReason = this.turnRuntimeIdentities.get(turnId)?.pendingInterruptReason ?? null;
          throw new DomainError("RUN_HANDOFF_ROLLED_BACK", "The run could not start. Please try again.", 503, true, payload.correlationId);
        }
        if (claimResult.status !== "claimed" && claimResult.status !== "committed") {
          // Stop can close the admission before handoff creates its own
          // receipt. Cleanup must survive loss of the rejection response.
          if (!claimable && (claimResult.status === "settled" || claimResult.status === "recovery_required"))
            await protectRollback("closed");
          const rejected = claimResult.status === "settled" && claimResult.admission?.workspaceId
            ? settledAdmissionRejection({ userId: claimResult.admission.userId, workspaceId: claimResult.admission.workspaceId,
                sessionId: claimResult.admission.sessionId, runId: claimResult.admission.runId,
                threadId: claimResult.admission.threadId, turnId: claimResult.admission.turnId,
                runAttemptId: claimResult.admission.runAttemptId }) : undefined;
          const recovery =
            claimResult.status === "already_claimed" ||
            claimResult.status === "recovery_required";
          return runEngineErrorResponse(
            request,
            this.env,
            recovery
              ? "This admitted turn already has an execution claim and requires recovery review."
              : "This turn is already settled or does not match its durable admission.",
            409,
            recovery
              ? "TURN_EXECUTION_ALREADY_CLAIMED"
              : "TURN_EXECUTION_NOT_CLAIMABLE",
            rejected ? { executionRejection: rejected } : undefined,
          );
        }
        executionClaim = { turnId, claimId };
        if (!startupOwner) {
          this.interruptRegistry.beginStartup(turnId);
          startupOwner = true;
        }
        if (!claimResult.admission) throw new Error("Claimed execution has no durable admission receipt");
        const claimedAdmission = Object.freeze({ ...claimResult.admission });
        // This owner instantiates NativeRunner regardless of an input harness label.
        // A genuine delegated path must dispatch to its own owner before this boundary.
        const nativeCredentials: NativeProviderCredentialContext = Object.freeze({
          binding: claimedAdmission.nativeProviderBinding,
          scope: Object.freeze({
            userId: claimedAdmission.userId, workspaceId: claimedAdmission.workspaceId!, sessionId: claimedAdmission.sessionId,
            threadId: claimedAdmission.threadId, runId: claimedAdmission.runId, turnId: claimedAdmission.turnId,
            runAttemptId: claimedAdmission.runAttemptId,
          }),
        });
        const effectivePayload: ExecuteRunPayload = { ...payload,
          input: resolveNativeAdmissionExecutionInput(payload.input, nativeCredentials, payload.correlationId) };
        retainedOwnerClaimed = true;
        nativeObserver?.claimed(Object.freeze({
          admission: claimedAdmission, correlationId: payload.correlationId, claimId,
          admissionLease: payload.admissionLease ? Object.freeze({ ...payload.admissionLease }) : undefined,
        }));
        startupInterruptReason = this.turnRuntimeIdentities.get(turnId)?.pendingInterruptReason ??
          this.interruptRegistry.takePendingRequest(turnId);
        if (startupInterruptReason) {
          attemptController.abort(new DOMException("Run cancelled", "AbortError"));
          // This creator has not called the resource preparation owner at all.
          // This is factual no-exposure, never an inference from an Error.
          preparationCleanup = { kind: "no_exposure" };
          throw new DOMException("Run cancelled before Native preparation", "AbortError");
        }
        const runtimeState = this.createRuntimeState();
        preparationCleanup = undefined;
        const assertCanStartCheckout = () => {
          startupInterruptReason ??= this.turnRuntimeIdentities.get(turnId)?.pendingInterruptReason ??
            this.interruptRegistry.takePendingRequest(turnId);
          if (!startupInterruptReason) return;
          attemptController.abort(new DOMException("Run cancelled", "AbortError"));
          throw new DOMException("Run cancelled before Native checkout reservation", "AbortError");
        };
        startupPhase = "workspace-scope";
        const resources = await prepareRuntimeExecutionResources(this.ctx, this.env, effectivePayload, claimedAdmission, nativeCredentials,
          receipt => { preparationCleanup = receipt; }, assertCanStartCheckout, attemptController.signal,
          phase => { startupPhase = phase; }, {
            claimId,
            readPermissions: () => this.nativeTurnOwners.get(turnId)?.turnPermissions(turnId),
          });
        const taskCheckoutLifecycle = resources.checkoutLifecycle;
        const editArtifactCoordinator = resources.artifacts;
        let titleOperation: Promise<unknown> | undefined;
        let providerDrained = false;
        let bodyDrained = false;
        let artifactsSettled = false;
        let checkoutSettled = taskCheckoutLifecycle === undefined;
        let failed: { error: unknown } | undefined;
        try {
          // Commit the handoff before any title, model or tool call. Preserve
          // a concurrent Stop written while checkout preparation was pending.
          await this.mapTurnToRun(turnId, payload.runId, {
            ...this.turnRuntimeIdentities.get(turnId)!, preparing: false,
          });
          assertCanStartCheckout();
          startupPhase = "runtime";
          const userMessageId = readLatestUserMessageId(effectivePayload.messages);
          editArtifactCoordinator?.setMessageContext({ userMessageId: userMessageId ?? undefined });
          const runtimeRunner = new RuntimeKernelNativeRunner(runtimeState, {
            env: this.env, sessionId: effectivePayload.sessionId, runId: effectivePayload.runId, userId: effectivePayload.userId,
            correlationId: effectivePayload.correlationId, requestOrigin: effectivePayload.requestOrigin,
          }, resources.agent, resources.runEngineDeps);
          const hookOrchestration = resources.hooks;
          this.threadInputRegistry.register(turnId, async (threadInput) =>
            await runtimeRunner.acceptThreadInput(threadInput),
          );
          const pendingInterruptReason = this.interruptRegistry.register(
            turnId,
            async (reason) => {
              startupInterruptReason = reason;
              attemptController.abort(new DOMException("Run cancelled", "AbortError"));
              await runtimeRunner.interrupt(turnId, reason);
            },
          );
          if (pendingInterruptReason) {
            startupInterruptReason = pendingInterruptReason;
            attemptController.abort(new DOMException("Run cancelled", "AbortError"));
            await runtimeRunner.interrupt(turnId, pendingInterruptReason);
          }
          this.approvalResolutionRegistry.register(
            turnId,
            async (approvalId, resolution) => {
              await runtimeRunner.resolveApproval(
                turnId,
                approvalId,
                resolution,
              );
            },
          );
          this.nativeTurnOwners.set(turnId, runtimeRunner);
          this.contextCompactionRegistry.register(turnId, async () => {
            await runtimeRunner.compact(turnId);
          });
          this.userInputResponses.register(turnId, async input => {
            // Recheck after replay, immediately before live delivery. An
            // already committed answer can still be confirmed after Stop.
            const current = this.turnRuntimeIdentities.get(turnId);
            if (input.response.answers.chatExchange && (!current || current.pendingInterruptReason ||
                current.runAttemptId !== runAttemptId || current.threadId !== threadId ||
                attemptController.signal.aborted || this.nativeTurnOwners.get(turnId) !== runtimeRunner))
              throw new Error("Question owner unavailable");
            await runtimeRunner.respondUserInput(input);
          });
          if (nativeObserver && resources.runEngineDeps.aiService && !attemptController.signal.aborted) {
            await scheduleClaimedInitialThreadTitle(this.env, {
              admission: claimedAdmission, identity, prompt: effectivePayload.input.prompt,
              ...(effectivePayload.input.providerTransport && effectivePayload.input.providerEndpoint ? {
                providerRuntimeRoute: {
                  providerId: effectivePayload.input.providerId!, modelId: effectivePayload.input.modelId!,
                  transport: effectivePayload.input.providerTransport, endpoint: effectivePayload.input.providerEndpoint,
                },
              } : {}),
              modelCapabilities: effectivePayload.input.metadata?.modelCapabilities,
              execution: Object.freeze({ service: resources.runEngineDeps.aiService,
                scope: nativeCredentials.scope, signal: attemptController.signal }),
              owner: { waitUntil: operation => {
                if (titleOperation) throw new Error("Native title operation was registered twice");
                titleOperation = operation;
                void operation.catch(() => undefined);
              } },
            });
          }
          // Kernel observers can settle before the original provider body. Keep
          // this attempt's checkout and execution ownership until that body drains.
          const executionResponse = await runtimeRunner.execute({
            input: effectivePayload.input,
            messages: resources.cloudContext
              ? [{ role: "user", content: resources.cloudContext }, ...effectivePayload.messages as CoreMessage[]]
              : effectivePayload.messages as CoreMessage[],
            tools: effectivePayload.tools,
            lifecycleEvents: this.lifecycleStore,
            hookOrchestration,
            turnId,
            runAttemptId,
            threadId,
            workspaceId: workspaceId.data,
            revisionOfTurnId: identity.revisionOfTurnId,
            continuationOfTurnId: identity.continuationOfTurnId,
            originalPromptId: identity.originalPromptId,
            workspace: resources.workspace,
          }).finally(async () => {
            await titleOperation;
            await resources.drainProviderRequests();
            providerDrained = true;
          }).then(async response => {
            if (!nativeObserver) return response;
            // This original response producer stays inside the DO attempt; an
            // admission ACK is never mistaken for its body having completed.
            const bytes = await response.arrayBuffer();
            bodyDrained = true;
            return new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers });
          }, error => {
            bodyDrained = true; // Rejected execution produced no response body.
            throw error;
          });
          console.log(
            formatDiagnosticLogLine("run/runtime", "engine-executed", {
              correlationId: effectivePayload.correlationId,
              runId: effectivePayload.runId,
              sessionId: effectivePayload.sessionId,
              responseStatus: executionResponse.status,
            }),
          );

          const persistedAssistantMessageId = await withTranscriptRepository(
            this.env,
            (repository) =>
              repository.getCanonicalAssistantMessageId?.({
                sessionId: effectivePayload.sessionId,
                userId: effectivePayload.userId!,
                turnId,
                phase: "final_answer",
              }) ?? Promise.resolve(null),
          );
          console.log(
            formatDiagnosticLogLine("run/runtime", "post-execution-handled", {
              correlationId: effectivePayload.correlationId,
              runId: effectivePayload.runId,
              sessionId: effectivePayload.sessionId,
              assistantMessageId: persistedAssistantMessageId,
            }),
          );
          if (persistedAssistantMessageId) {
            editArtifactCoordinator?.setMessageContext({
              assistantMessageId: persistedAssistantMessageId,
            });
          }
          await editArtifactCoordinator?.waitForPendingCapture();
          artifactsSettled = true;
          const lifecycleEvents = await readAllLifecycleEvents(
            this.lifecycleStore,
            turnId,
          );
          const terminalLifecycleEvent = lifecycleEvents.find(
            isTerminalLifecycleEvent,
          );
          if (!terminalLifecycleEvent) {
            throw new DomainError(
              "RUNTIME_TERMINAL_SETTLEMENT_MISSING",
              "Runtime completed without a canonical terminal lifecycle event.",
              502,
              false,
              effectivePayload.correlationId,
            );
          }
          await taskCheckoutLifecycle?.settle(
            terminalLifecycleEvent.type === "turn.completed"
              ? { status: "settled" }
              : {
                  status: "failed",
                  failureCode:
                    terminalLifecycleEvent.type === "turn.interrupted"
                      ? "RUNTIME_TURN_INTERRUPTED"
                      : "RUNTIME_TERMINAL_FAILURE",
                },
          );
          checkoutSettled = true;
          console.log(
            formatDiagnosticLogLine("run/runtime", "artifacts-settled", {
              correlationId: effectivePayload.correlationId,
              runId: effectivePayload.runId,
              sessionId: effectivePayload.sessionId,
            }),
          );

          return withRunEngineHeaders(request, this.env, executionResponse, {
            "X-Thread-Id": threadId,
            "X-Turn-Id": turnId,
            "X-Run-Attempt-Id": runAttemptId,
          });
        } catch (error) {
          if (taskCheckoutLifecycle && !taskCheckoutLifecycle.isSettled) {
            try {
              await taskCheckoutLifecycle?.settle({
                status: "failed",
                failureCode: "RUN_PIPELINE_FAILED",
              });
              checkoutSettled = true;
            } catch (settlement) {
              const primary = mapRunExecutionErrorToDomain(error, effectivePayload.correlationId) ?? new DomainError(
                "TASK_CHECKOUT_SETTLEMENT_FAILED",
                "The task failed and its isolated checkout could not be settled. Retry after capacity recovery.",
                503,
                true,
                effectivePayload.correlationId,
                {
                  checkoutId: resources.checkoutId,
                  runAttemptId,
                },
              );
              error = checkoutFailure(primary, error, settlement);
            }
          }
          failed = { error };
          throw error;
        } finally {
          try {
            await titleOperation;
            await resources.drainProviderRequests();
            providerDrained = true;
            if (!artifactsSettled) {
              await editArtifactCoordinator?.waitForPendingCapture();
              artifactsSettled = true;
            }
            await taskCheckoutLifecycle?.release();
            // A void checkout/session release (including HTTP 404) proves no
            // physical closure. Repository Plan also acquired that owner, so
            // retain its grant until an exact cleanup/retention receipt exists.
            if (providerDrained && bodyDrained && artifactsSettled && checkoutSettled) {
              if (!resources.workspace && taskCheckoutLifecycle === undefined) {
                nativeObserver?.resourcesSettled("closed");
              } else if (taskCheckoutLifecycle?.retainedForReview) {
                nativeObserver?.resourcesSettled("retained_for_review");
              }
            }
          } catch (cleanup) {
            if (failed && taskCheckoutLifecycle) throw checkoutFailure(failed.error, cleanup);
            throw cleanup;
          } finally {
            startupInterruptReason =
              this.interruptRegistry.takePendingRequest(turnId) ??
              startupInterruptReason;
            this.interruptRegistry.unregister(turnId);
            this.approvalResolutionRegistry.unregister(turnId);
            this.userInputResponses.unregister(turnId);
            this.nativeTurnOwners.delete(turnId);
            this.contextCompactionRegistry.unregister(turnId);
            this.threadInputRegistry.unregister(turnId);
          }
        }
      });
    } catch (error: unknown) {
      // A failed read or intent write cannot authorize execution or a bare
      // release. Keep each candidate separate so stale retries cannot erase
      // another generation's evidence, even before a runtime map exists.
      if (!handoffStarted && payload.admissionLease?.created === true && payload.identity && payload.userId) {
        const rollback = await protectRollback("startup");
        if (rollback) {
          executionClaim = rollback;
          unusedGrantReleased = true;
          startupInterruptReason = this.turnRuntimeIdentities.get(rollback.turnId)?.pendingInterruptReason ?? null;
        }
        error = unusedGrantReleased
          ? new DomainError("RUN_HANDOFF_ROLLED_BACK", "The run could not start. Please try again.", 503, true, payload.correlationId)
          : new DomainError("RUN_STARTUP_UNCONFIRMED", "Check the saved status of this attempt.", 503, true, payload.correlationId);
      }
      const domainError = mapRunExecutionErrorToDomain(
        error,
        payload.correlationId,
      );
      const claimedExecution = executionClaim as {
        turnId: TurnId;
        claimId: string;
      } | null;
      if (claimedExecution) {
        if (payload.identity) {
          await this.recordRuntimeFailure(payload.identity, startupPhase === "runtime" ? "runtime" : "startup",
            runtimeFailureCause(error));
        }
        // Keep upstream prose, repository data and credential bindings out of diagnostics.
        if (this.env.ENVIRONMENT === "development" && startupPhase !== "runtime") {
          console.warn(formatDiagnosticLogLine("run/runtime", "startup-failed", {
            runId: payload.runId,
            phase: startupPhase,
            domainCode: domainError && /^[A-Z][A-Z0-9_]{1,79}$/.test(domainError.code) ? domainError.code : "UNCLASSIFIED",
            status: domainError?.status,
            retryable: domainError?.retryable,
          }));
        }
        startupInterruptReason =
          this.interruptRegistry.takePendingRequest(claimedExecution.turnId) ??
          startupInterruptReason;
        this.interruptRegistry.unregister(claimedExecution.turnId);
        try {
          const identity = payload.identity;
          if (identity && payload.userId && startupPhase !== "runtime") {
            await settleOwnedStartupFailure({
              // Preparation can fail after checkout acquisition. Keep the
              // physical grant until its own cleanup receipt or expiry.
              disposition: preparationCleanup ?? { kind: "preparation_failed" },
              store: this.lifecycleStore,
              claim: claimedExecution,
              identity: {
                turnId: identity.turnId,
                runAttemptId: identity.runAttemptId,
                threadId: identity.threadId,
                workspaceId: workspaceIdFromExternalId(identity.workspaceId),
                admittedWorkspaceId: identity.workspaceId,
                ...(identity.revisionOfTurnId
                  ? { revisionOfTurnId: identity.revisionOfTurnId }
                  : {}),
                ...(identity.continuationOfTurnId
                  ? { continuationOfTurnId: identity.continuationOfTurnId }
                  : {}),
                ...(identity.originalPromptId
                  ? { originalPromptId: identity.originalPromptId }
                  : {}),
                userId: payload.userId,
                sessionId: payload.sessionId,
                runId: payload.runId,
                correlationId: payload.correlationId,
              },
              markRecoveryRequired: (claim) =>
                withTurnAdmissionRepository(this.env, (repository) =>
                  repository.markRecoveryRequired(claim),
                ),
              readAdmission: () =>
                withTurnAdmissionRepository(this.env, (repository) =>
                  repository.getByTurnId(claimedExecution.turnId),
                ),
              interruptReason: startupInterruptReason,
              failure: preparationCleanup || (domainError && startupFailureReasons.has(domainError.code))
                ? toStartupLifecycleFailure(error, domainError, payload.correlationId)
                : {
                    code: "workspace_prepare_failed", retryable: false, correlationId: payload.correlationId,
                    message: "Cloud workspace setup failed before the agent started. Check the environment and available capacity.",
                    details: { phase: startupPhase },
                  },
            });
          } else {
            await withTurnAdmissionRepository(this.env, (repository) =>
              repository.markRecoveryRequired(claimedExecution),
            );
          }
        } catch (recoveryError) {
          console.error(formatDiagnosticLogLine("run/runtime", "claim-settlement-failed", {
            turnId: claimedExecution.turnId, cause: runtimeFailureCause(recoveryError),
          }));
        }
      }
      if (domainError) {
        const { status, code, message, metadata } =
          mapDomainErrorToHttp(domainError);
        return runEngineErrorResponse(
          request,
          this.env,
          message,
          status,
          code,
          metadata,
        );
      }
      reportBrainError(this.env, {
        request,
        operation: "run.engine.execute",
        error,
        context: {
          correlationId: payload.correlationId,
          runId: payload.runId,
          sessionId: payload.sessionId,
        },
      });
      return runEngineErrorResponse(
        request,
        this.env,
        "Runtime execution failed before the run could settle. Retry the request or narrow the task.",
        500,
        "RUNTIME_EXECUTION_FAILED",
      );
    } finally {
      // This receipt comes from the preparation owner, after known no-exposure
      // or successful compensation. An arbitrary preparation Error grants nothing.
      if (preparationCleanup && executionClaim && retainedOwnerClaimed) nativeObserver?.resourcesSettled("closed");
      // Binding validation precedes the observer ACK. A committed claim now
      // owns its exact grant even if validation fails before any exposure.
      const unacknowledged = executionClaim as { claimId: string } | null;
      if (preparationCleanup && unacknowledged && !unusedGrantReleased && !retainedOwnerClaimed && payload.identity) {
        await new RunAdmissionService(this.env).releaseAttempt(
          payload.identity.runAttemptId, payload.admissionLease, unacknowledged.claimId, payload.correlationId,
        ).catch(() => console.warn("[run/admission] Unacknowledged claim release remains unresolved"));
      }
      if (startupOwner && payload.identity) this.interruptRegistry.unregister(payload.identity.turnId);
    }
  }

  private createRuntimeState() {
    return tagRuntimeStateSemantics(
      this.ctx as unknown as LegacyDurableObjectState,
      "do",
    );
  }

  private async persistCanonicalRunEvent(
    event: RunEvent,
    correlationId: string,
  ): Promise<void> {
    await this.createCanonicalEventSink().persist(event, correlationId);
  }

  private createCanonicalEventSink(): CanonicalRunEventSink {
    return (
      this.dependencies.canonicalEventSink ??
      new RunEngineCanonicalEventSink(this.env)
    );
  }

  private async ensureTurnToRunMapLoaded(): Promise<void> {
    if (this.turnToRunMapLoaded) {
      this.pruneStaleTurnMappings();
      return;
    }

    const raw = await this.ctx.storage.get<Record<string, string>>(
      RunEngineRequestHandler.TURN_MAP_STORAGE_KEY,
    );
    if (raw && typeof raw === "object") {
      for (const [turnId, runId] of Object.entries(raw)) {
        this.turnToRunMap.set(turnId, runId);
      }
    }
    const identities = await this.ctx.storage.get<
      Record<string, TurnRuntimeIdentity>
    >(RunEngineRequestHandler.TURN_IDENTITY_STORAGE_KEY);
    if (identities && typeof identities === "object") {
      for (const [turnId, value] of Object.entries(identities)) {
        const identity = TurnRuntimeIdentitySchema.parse(value);
        if (identity.turnId !== turnId || this.turnToRunMap.get(turnId) !== identity.runId)
          throw new Error("Stored runtime scope identity is inconsistent");
        this.turnRuntimeIdentities.set(turnId, identity);
      }
    }

    this.turnToRunMapLoaded = true;
  }

  private async persistTurnToRunMap(): Promise<void> {
    const entries: Record<string, string> = {};
    for (const [turnId, runId] of this.turnToRunMap) {
      entries[turnId] = runId;
    }
    await this.ctx.storage.put(
      RunEngineRequestHandler.TURN_MAP_STORAGE_KEY,
      entries,
    );
    await this.ctx.storage.put(
      RunEngineRequestHandler.TURN_IDENTITY_STORAGE_KEY,
      Object.fromEntries(this.turnRuntimeIdentities),
    );
  }

  private async mapTurnToRun(
    turnId: string,
    runId: string,
    identity: TurnRuntimeIdentity,
  ): Promise<void> {
    this.turnToRunMap.set(turnId, runId);
    this.turnRuntimeIdentities.set(turnId, TurnRuntimeIdentitySchema.parse(identity));
    this.pruneStaleTurnMappings();
    await this.persistTurnToRunMap();
  }

  private pruneStaleTurnMappings(): void {
    const maxCount = 10_000;
    if (this.turnToRunMap.size <= maxCount) {
      return;
    }
    // An unresolved claim/Stop marker is ownership evidence, not disposable
    // scope history. Liveness or a history-size limit cannot retire it.
    const keys = [...this.turnToRunMap.keys()].filter(turnId => {
      const identity = this.turnRuntimeIdentities.get(turnId);
      return !identity?.plannedExecutionClaimId && !identity?.pendingInterruptReason;
    });
    const toDelete = keys.slice(0, this.turnToRunMap.size - maxCount);
    for (const key of toDelete) {
      this.turnToRunMap.delete(key);
      this.turnRuntimeIdentities.delete(key);
    }
  }

  private buildEventsResponse(events: unknown[], runId: string): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        }
        controller.close();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Transfer-Encoding": "chunked",
        "Cache-Control": "no-cache",
        "X-Run-Id": runId,
      },
    });
  }
}


// These domain failures have user-facing diagnostics even if snapshot
// acquisition failed before the checkout handed us a cleanup disposition.
// Other preparation failures retain the generic message at that boundary.
const startupFailureReasons = new Map([
  ["TASK_SNAPSHOT_AUTH_REQUIRED", "github_repository_access_required"],
  ["TASK_SNAPSHOT_AUTH_INVALID", "github_repository_access_required"],
  ["CLOUD_REPOSITORY_ACCESS_DENIED", "github_repository_access_required"],
  ["TASK_SNAPSHOT_RESOLUTION_FAILED", "repository_snapshot_unavailable"],
  ["CLOUD_ENVIRONMENT_UNAVAILABLE", "cloud_environment_unavailable"],
  ["NATIVE_PHYSICAL_PREPARATION_UNAVAILABLE", "cloud_worker_unavailable"],
]);

function toStartupLifecycleFailure(
  error: unknown,
  domainError: DomainError | null,
  correlationId: string,
): ProtocolError {
  const reason = domainError && startupFailureReasons.get(domainError.code);
  const message = sanitizeLogText(
    domainError?.message ?? sanitizeUnknownError(error),
  ).slice(0, 10_000);
  return {
    code: "workspace_prepare_failed",
    message: message || "Runtime setup failed before execution began.",
    retryable: domainError?.retryable ?? true,
    correlationId: correlationId || null,
    details: domainError
      ? {
          domainCode: sanitizeLogText(domainError.code),
          httpStatus: domainError.status,
          ...(reason ? { reason } : {}),
        }
      : null,
  };
}

function sameTurnRuntimeIdentity(
  expected: TurnRuntimeIdentity,
  received: TurnRuntimeIdentity,
): boolean {
  return (
    expected.runId === received.runId &&
    expected.workspaceId === received.workspaceId &&
    expected.threadId === received.threadId &&
    expected.turnId === received.turnId &&
    expected.runAttemptId === received.runAttemptId &&
    expected.sessionId === received.sessionId
  );
}

function isTerminalLifecycleEvent(
  event: LifecycleEvent,
): event is Extract<
  LifecycleEvent,
  { type: "turn.completed" | "turn.failed" | "turn.interrupted" }
> {
  return (
    event.type === "turn.completed" ||
    event.type === "turn.failed" ||
    event.type === "turn.interrupted"
  );
}

function readLatestUserMessageId(
  messages: ExecuteRunPayload["messages"],
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") {
      continue;
    }
    return message.id?.trim() || null;
  }
  return null;
}

type ParsedLifecycleQuery<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

function parseLifecycleEventsQuery(
  request: Request,
): ParsedLifecycleQuery<z.infer<typeof LifecycleEventsQuerySchema>> {
  const url = new URL(request.url);
  return parseLifecycleQuery(
    {
      turnId: readTurnId(url),
      afterSequence: readOptionalSequence(url.searchParams),
      limit: readOptionalLimit(url.searchParams),
    },
    LifecycleEventsQuerySchema,
  );
}

function parseTurnDiffQuery(
  request: Request,
): ParsedLifecycleQuery<z.infer<typeof TurnDiffQuerySchema>> {
  const url = new URL(request.url);
  return parseLifecycleQuery(
    {
      turnId: readTurnId(url),
    },
    TurnDiffQuerySchema,
  );
}

function parseLifecycleQuery<TSchema extends z.ZodTypeAny>(
  input: unknown,
  schema: TSchema,
): ParsedLifecycleQuery<z.infer<TSchema>> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  return {
    ok: false,
    message: parsed.error.issues[0]?.message ?? "Invalid lifecycle query",
  };
}

function readTurnId(url: URL): string | null {
  return readTurnIdFromPath(url.pathname) ?? url.searchParams.get("turnId");
}

function readTurnIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/turns\/([^/]+)\/lifecycle-events$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function readOptionalSequence(params: URLSearchParams): number | null {
  const value = params.get("afterSequence");
  return value === null || value.trim() === "" ? null : Number(value);
}

function readOptionalLimit(params: URLSearchParams): number {
  const value = params.get("limit");
  return value === null || value.trim() === "" ? 100 : Number(value);
}

async function readAllLifecycleEvents(
  store: LifecycleEventStore,
  turnId: string,
): Promise<LifecycleEvent[]> {
  const events: LifecycleEvent[] = [];
  let afterSequence: number | null = null;
  for (;;) {
    const replay = await store.replay({
      turnId: TurnIdSchema.parse(turnId),
      afterSequence,
      limit: 1_000,
    });
    events.push(...replay.events);
    if (replay.events.length < 1_000 || replay.nextSequence === null)
      return events;
    if (replay.nextSequence === afterSequence) {
      throw new Error(
        `Lifecycle replay cursor did not advance for turn ${turnId}`,
      );
    }
    afterSequence = replay.nextSequence;
  }
}

function mapLifecycleApprovalDecision(
  decision: "approved" | "denied" | "cancelled",
): z.infer<typeof ApprovalDecisionKindSchema> {
  switch (decision) {
    case "approved":
      return "allow_once";
    case "cancelled":
      return "abort";
    case "denied":
      return "deny";
  }
}

function mapApprovalResolutionErrorStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message.includes("No pending approval request") ||
    message.includes("does not match pending request") ||
    message.includes("already resolved differently")
  ) {
    return 409;
  }
  if (
    message.includes("not allowed for this request") ||
    message.includes("rejected because it is too broad") ||
    message.includes("authenticated user id")
  ) {
    return 400;
  }
  return 500;
}

async function findLifecycleApprovalEvents(
  store: LifecycleEventStore,
  turnId: string,
  approvalId: string,
): Promise<{
  requested: Extract<LifecycleEvent, { type: "approval.requested" }> | null;
  decided: Extract<LifecycleEvent, { type: "approval.decided" }> | null;
}> {
  let afterSequence: number | null = null;
  let requested: Extract<
    LifecycleEvent,
    { type: "approval.requested" }
  > | null = null;
  let decided: Extract<LifecycleEvent, { type: "approval.decided" }> | null =
    null;
  for (;;) {
    const replay = await store.replay({
      turnId: TurnIdSchema.parse(turnId),
      afterSequence,
      limit: 1_000,
    });
    for (const event of replay.events) {
      if (
        event.type !== "approval.requested" &&
        event.type !== "approval.decided"
      ) {
        continue;
      }
      if (event.approvalId !== approvalId) continue;
      if (event.type === "approval.requested") requested = event;
      if (event.type === "approval.decided") decided = event;
    }
    if (
      replay.events.length < 1_000 ||
      replay.nextSequence === null ||
      replay.nextSequence === afterSequence
    ) {
      break;
    }
    afterSequence = replay.nextSequence;
  }
  return { requested, decided };
}

function isMatchingInChatGrantRequest(
  grantScope: ApprovalGrantScope,
  event: Extract<LifecycleEvent, { type: "approval.requested" }>,
  workspaceId: string,
): boolean {
  const payload = event.payload;
  if (
    !Array.isArray(payload.options) ||
    !payload.options.some(
      (option) =>
        typeof option === "object" &&
        option !== null &&
        "id" in option &&
        option.id === `allow_${grantScope}`,
    )
  ) {
    return false;
  }
  const metadata = payload.metadata;
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    return false;
  }
  return (
    typeof metadata.grantMatcherKey === "string" &&
    metadata.grantMatcherKey.length > 0 &&
    metadata.grantWorkspaceId === workspaceId
  );
}

function isMatchingLifecycleApprovalDecision(
  event: LifecycleEvent,
  decision: z.infer<typeof ApprovalDecisionSchema>,
  grantScope?: ApprovalGrantScope,
): boolean {
  return (
    event.type === "approval.decided" &&
    "status" in event.payload &&
    event.payload.status === decision &&
    (event.payload.grantScope ?? "once") === (grantScope ?? "once")
  );
}
