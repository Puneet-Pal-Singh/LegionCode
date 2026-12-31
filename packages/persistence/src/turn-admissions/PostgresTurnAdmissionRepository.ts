import {
  NativeProviderBindingScopeSchema, NativeProviderAdmissionRouteSchema,
  parseNativeProviderBindingForAdmission,
  type NativeProviderAdmissionCapture, type NativeProviderAdmissionCaptureInput,
  type NativeProviderBinding, type NativeProviderBindingScope,
} from "./native-provider-binding.js";
import type { SqlClient, SqlRow } from "../sql.js";
import { HarnessControlPlaneConflictError, PostgresHarnessControlPlaneRepository, parseHarnessAdmissionReceipt } from "../harness/PostgresHarnessControlPlaneRepository.js";
import { PostgresRunRepository } from "../runs/PostgresRunRepository.js";
import { PostgresTranscriptRepository } from "../sessions/PostgresTranscriptRepository.js";
import type {
  AdmitContinuationInput,
  AdmitTurnWithPromptInput,
  InterruptedTurnTarget,
  InterruptedTurnTargetInput,
  ReserveTurnAdmissionInput,
  ReserveQueuedStartInput,
  ReserveQueuedStartResult,
  TurnAdmissionRecord,
  TurnAdmissionRepository,
  NativeRootAdmissionGuardInput,
} from "./types.js";
import {
  ThreadInputQueueItemSchema, HarnessAdmissionSelectionSchema, AppServerEnvironmentIdSchema,
  cloudReportSender, EnqueueThreadInputCommandSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";

interface AdmissionRow extends SqlRow {
  native_provider_binding_json?: unknown;
  harness_admission_receipt_json?: unknown;
  task_id?: string | null;
  task_user_id?: string | null;
  task_workspace_id?: string | null;
  session_id?: string;
  client_message_id?: string;
  thread_id?: string;
  turn_id?: string;
  run_attempt_id?: string;
  run_id?: string;
  workspace_id?: string | null;
  revision_of_turn_id?: string | null;
  continuation_of_turn_id?: string | null;
  original_prompt_id?: string | null;
  continuation_terminal_sequence?: number | string | null;
  admission_state?: "reserved" | "admitted";
  execution_claim_id?: string | null;
  execution_claimed_at?: string | Date | null;
  execution_state?: "pending" | "running" | "recovery_required" | "settled";
  request_fingerprint?: string | null;
  admission_order?: number | string | null;
  created_at?: string | Date;
  admitted_at?: string | Date | null;
  owner_user_id?: string;
  session_workspace_id?: string | null;
  run_user_id?: string | null;
  run_session_id?: string | null;
  run_workspace_id?: string | null;
  terminal_turn_id?: string | null;
  current_turn_id?: string | null;
  active_run_id?: string | null;
  revision?: number | string;
  paused?: boolean;
  id?: string;
  user_id?: string;
  content_json?: unknown;
  configuration_json?: unknown;
  version?: number | string;
  state?: string;
  delivery?: string;
  fingerprint?: string;
  client_input_id?: string;
  order_number?: number | string;
  receipt_json?: unknown;
  payload_json?: unknown;
  event_json?: unknown;
  prompt_id?: string;
  prompt_client_message_id?: string | null;
  prompt_parts?: unknown;
  source_run_id?: string;
  prompt_text?: string;
  terminal_event_json?: unknown;
  resume_artifact_event_json?: unknown;
  canonical_prompt_id?: string;
  snapshot_event_json?: unknown;
  prompt_message_id?: string;
}

export class TurnAdmissionConflictError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "TurnAdmissionConflictError";
  }
}

function assertOwnedTaskScope(
  session: AdmissionRow,
  userId: string,
  expectedTaskId: string | null,
): void {
  if (expectedTaskId && session.task_id !== expectedTaskId) {
    throw new TurnAdmissionConflictError("Conversation task does not match", "task_scope_conflict");
  }
  if (session.task_id && !session.task_user_id) {
    throw new TurnAdmissionConflictError("Conversation task was not found", "task_scope_conflict");
  }
  if (session.task_user_id && session.task_user_id !== userId) {
    throw new TurnAdmissionConflictError("Conversation task belongs to a different owner", "task_scope_conflict");
  }
  if (
    session.session_workspace_id != null &&
    session.task_workspace_id != null &&
    session.session_workspace_id !== session.task_workspace_id
  ) {
    throw new TurnAdmissionConflictError("Conversation session and task workspaces do not match", "workspace_conflict");
  }
}

function resolveEstablishedWorkspace(session: AdmissionRow): string | null {
  return session.session_workspace_id ?? session.task_workspace_id ?? null;
}

export class PostgresTurnAdmissionRepository implements TurnAdmissionRepository {
  constructor(private readonly client: SqlClient,
    private readonly nativeProviderCapture?: NativeProviderAdmissionCapture,
    private readonly expectedHarnessEnvironmentId?: string | null) {}

  async assertNativeRootAdmissionAllowed(input: NativeRootAdmissionGuardInput): Promise<void> {
    input = structuredClone(input);
    if (this.expectedHarnessEnvironmentId === undefined || this.expectedHarnessEnvironmentId === null) return;
    await this.client.transaction(async (tx) => {
      const session = (await tx.query<AdmissionRow>(LOCK_OWNED_SESSION_SQL,
        [input.sessionId, input.userId, input.runId])).rows[0];
      if (!session || session.thread_id !== input.threadId || resolveEstablishedWorkspace(session) !== input.workspaceId)
        throw new TurnAdmissionConflictError("Conversation scope does not match", "thread_scope_conflict");
      assertOwnedTaskScope(session, input.userId, session.task_id ?? null);
      const prior = (await tx.query<AdmissionRow>(READ_SESSION_CLIENT_SQL,
        [input.sessionId, input.clientMessageId])).rows[0];
      if (prior) {
        const saved = mapAdmission(prior);
        if (saved.userId !== input.userId || saved.workspaceId !== input.workspaceId || saved.threadId !== input.threadId ||
            saved.runId !== input.runId || saved.turnId !== input.turnId || saved.runAttemptId !== input.runAttemptId)
          throw new TurnAdmissionConflictError("Admission identity does not match", "identity_conflict");
        if (saved.harnessSelection?.selection)
          throw new TurnAdmissionConflictError("The frozen hosted harness execution is unavailable", "hosted_harness_execution_unavailable");
        if (saved.state === "admitted") return;
        if (saved.continuationOfTurnId !== null) {
          const parentRow = (await tx.query<AdmissionRow>(READ_BY_TURN_SQL, [saved.continuationOfTurnId])).rows[0];
          const parent = parentRow ? mapAdmission(parentRow) : null;
          if (!parent || parent.state !== "admitted" || parent.userId !== input.userId || parent.sessionId !== input.sessionId ||
              parent.workspaceId !== input.workspaceId || parent.threadId !== input.threadId)
            throw new TurnAdmissionConflictError("Frozen continuation parent does not match", "continuation_target_conflict");
          if (parent.harnessSelection?.selection)
            throw new TurnAdmissionConflictError("The frozen hosted harness execution is unavailable", "hosted_harness_execution_unavailable");
          return;
        }
      }
      await this.assertNativeRootSelectionWithin(tx, input);
    });
  }

  private async assertNativeRootSelectionWithin(tx: SqlClient,
    input: Pick<NativeRootAdmissionGuardInput, "userId" | "workspaceId" | "sessionId" | "threadId">): Promise<void> {
    const placement = this.expectedHarnessEnvironmentId;
    if (placement === undefined || placement === null) return;
    const parsedPlacement = AppServerEnvironmentIdSchema.safeParse(placement);
    if (!parsedPlacement.success)
      throw new TurnAdmissionConflictError("Hosted placement is unavailable", "hosted_harness_execution_unavailable");
    const environmentId = parsedPlacement.data;
    try {
      await new PostgresHarnessControlPlaneRepository(tx).assertNativeRootSelectionWithin(tx, {
        scope: { userId: input.userId, workspaceId: input.workspaceId, environmentId },
        sessionId: input.sessionId, threadId: input.threadId, expectedEnvironmentId: environmentId,
      });
    } catch (error) {
      if (error instanceof HarnessControlPlaneConflictError && error.code === "execution_unavailable")
        throw new TurnAdmissionConflictError("The selected hosted harness execution is unavailable", "hosted_harness_execution_unavailable");
      throw error;
    }
  }

  async reserve(input: ReserveTurnAdmissionInput): Promise<TurnAdmissionRecord> {
    return await this.client.transaction(async (tx) => {
      const sessionResult = await tx.query<AdmissionRow>(LOCK_OWNED_SESSION_SQL, [
        input.sessionId,
        input.userId,
        input.runId,
      ]);
      const session = sessionResult.rows[0];
      if (!session) {
        throw new TurnAdmissionConflictError("Owned conversation not found", "session_not_found");
      }
      assertOwnedTaskScope(session, input.userId, session.task_id ?? null);
      const establishedWorkspace = resolveEstablishedWorkspace(session);
      if (establishedWorkspace !== null && establishedWorkspace !== input.workspaceId) {
        throw new TurnAdmissionConflictError("Conversation workspace does not match", "workspace_conflict");
      }
      if (
        session.run_user_id &&
        (session.run_user_id !== input.userId ||
          session.run_session_id !== input.sessionId ||
          (session.run_workspace_id ?? null) !== input.workspaceId &&
          session.run_workspace_id !== null)
      ) {
        throw new TurnAdmissionConflictError("Run belongs to a different owner, conversation, or workspace", "run_scope_conflict");
      }

      const establishedThreadId = session.thread_id;
      const canonicalThreadId = establishedThreadId ?? input.threadId;
      const canonicalWorkspaceId = establishedWorkspace ?? input.workspaceId;
      if (!establishedThreadId || session.session_workspace_id == null) {
        await tx.query(BIND_SESSION_THREAD_SQL, [input.sessionId, input.userId, input.threadId, canonicalWorkspaceId]);
      }
      if (session.session_workspace_id == null && canonicalWorkspaceId !== null) {
        await tx.query(BIND_SESSION_WORKSPACE_SQL, [input.sessionId, input.userId, canonicalWorkspaceId]);
      }
      if (session.run_user_id === input.userId && session.run_session_id === input.sessionId && session.run_workspace_id == null && input.workspaceId !== null) {
        await tx.query(BIND_OWNED_RUN_WORKSPACE_SQL, [input.runId, input.userId, input.sessionId, input.workspaceId]);
      }

      const existingResult = await tx.query<AdmissionRow>(READ_SESSION_CLIENT_SQL, [
        input.sessionId,
        input.clientMessageId,
      ]);
      const existing = existingResult.rows[0];
      if (existing) {
        const record = mapAdmission(existing);
        if (
          record.runId !== input.runId ||
          record.workspaceId !== input.workspaceId ||
          record.revisionOfTurnId !== (input.revisionOfTurnId ?? null) ||
          record.continuationOfTurnId !== (input.continuationOfTurnId ?? null) ||
          record.originalPromptId !== (input.originalPromptId ?? null) ||
          record.continuationTerminalSequence !== (input.continuationTerminalSequence ?? null) ||
          record.turnId !== input.turnId
        ) {
          throw new TurnAdmissionConflictError("Client message is already reserved for a different turn identity", "client_message_conflict");
        }
        return record;
      }

      if (input.revisionOfTurnId) {
        const revisionResult = await tx.query<AdmissionRow>(READ_REVISION_TURN_SQL, [
          input.sessionId,
          input.revisionOfTurnId,
        ]);
        if (!revisionResult.rows[0]) {
          throw new TurnAdmissionConflictError("Revision target is not an owned admitted turn", "revision_target_not_found");
        }
        if (!revisionResult.rows[0].terminal_turn_id) {
          throw new TurnAdmissionConflictError("Revision target is not terminal", "revision_target_not_terminal");
        }
      }

      const hasContinuation = Boolean(
        input.continuationOfTurnId || input.originalPromptId || input.continuationTerminalSequence != null,
      );
      if (hasContinuation) {
        if (
          !input.continuationOfTurnId ||
          !input.originalPromptId ||
          input.continuationTerminalSequence == null
        ) {
          throw new TurnAdmissionConflictError(
            "Continuation turn, root prompt, and terminal sequence must be supplied together",
            "continuation_identity_incomplete",
          );
        }
        const continuation = await tx.query<AdmissionRow>(READ_CONTINUATION_TARGET_SQL, [
          input.sessionId,
          input.continuationOfTurnId,
          input.continuationTerminalSequence,
          input.originalPromptId,
        ]);
        if (!continuation.rows[0]) {
          throw new TurnAdmissionConflictError(
            "Resume target is no longer the latest interrupted turn or its original prompt does not match",
            "continuation_target_conflict",
          );
        }
      }

      const inserted = await tx.query<AdmissionRow>(INSERT_RESERVED_SQL, [
        input.sessionId,
        input.clientMessageId,
        canonicalThreadId,
        input.turnId,
        input.runAttemptId,
        input.runId,
        input.workspaceId,
        input.revisionOfTurnId ?? null,
        input.continuationOfTurnId ?? null,
        input.originalPromptId ?? null,
        input.continuationTerminalSequence ?? null,
      ]);
      return mapAdmission(requiredRow(inserted.rows[0]));
    });
  }

  async reserveQueuedStart(input: ReserveQueuedStartInput): Promise<ReserveQueuedStartResult> {
    input = structuredClone(input);
    validateHarnessCapture(input);
    return await this.client.transaction(async (tx) => {
      const clientMessageId = `thread-input:${input.itemId}`;
      const dedupeKey = clientMessageId;
      const sessionResult = await tx.query<AdmissionRow>(LOCK_OWNED_SESSION_SQL, [
        input.sessionId,
        input.userId,
        input.runId,
      ]);
      const session = sessionResult.rows[0];
      if (!session || session.thread_id !== input.threadId || resolveEstablishedWorkspace(session) !== input.workspaceId) {
        throw new TurnAdmissionConflictError("Conversation, thread, or workspace scope does not match", "thread_scope_conflict");
      }
      assertOwnedTaskScope(session, input.userId, input.taskId);
      const stateResult = await tx.query<AdmissionRow>(LOCK_THREAD_INPUT_STATE_SQL, [
        input.sessionId,
        input.threadId,
        input.workspaceId,
      ]);
      const state = stateResult.rows[0];
      if (!state) throw new TurnAdmissionConflictError("Thread input state was not found", "thread_scope_conflict");
      const currentRevision = numberValue(state.revision, "thread_input_revision");
      const priorResult = await tx.query<AdmissionRow>(READ_SESSION_CLIENT_SQL, [input.sessionId, clientMessageId]);
      const prior = priorResult.rows[0];
      if (prior) {
        const admission = mapAdmission(prior);
        assertSameAdmissionReservation(admission, input, clientMessageId);
        if (admission.state !== "admitted" || admission.requestFingerprint !== input.requestFingerprint) {
          throw new TurnAdmissionConflictError("Queued input admission is incomplete or has a different fingerprint", "fingerprint_conflict");
        }
        await this.captureHarnessSelection(tx, input, admission);
        const itemResult = await tx.query<AdmissionRow>(READ_QUEUED_START_SQL, [
          input.sessionId, input.userId, input.threadId, input.workspaceId, input.itemId,
        ]);
        const item = itemResult.rows[0] ? mapQueuedStart(itemResult.rows[0]) : null;
        const promptResult = await tx.query<AdmissionRow>(READ_PROMPT_BY_DEDUPE_SQL, [input.sessionId, dedupeKey]);
        const promptMessageId = promptResult.rows[0]?.prompt_message_id;
        if (item) assertQueuedUser(item.clientInputId);
        if (!item || typeof promptMessageId !== "string") throw new TurnAdmissionConflictError("Admitted queue projection is missing and needs recovery", "prompt_projection_missing");
        const run = await new PostgresRunRepository(tx).getRun(input.runId, input.userId);
        if (!run) throw new TurnAdmissionConflictError("Admitted run projection is missing", "run_projection_missing");
        return {
          status: "admitted",
          admission,
          revision: currentRevision,
          acceptedInput: item ? { inputId: item.itemId, clientInputId: item.clientInputId } : null,
          promptMessageId,
          run,
          item,
        };
      }
      if (currentRevision !== input.expectedRevision) {
        const currentItemResult = await tx.query<AdmissionRow>(READ_QUEUED_START_SQL, [
          input.sessionId, input.userId, input.threadId, input.workspaceId, input.itemId,
        ]);
        const currentItem = currentItemResult.rows[0] ? mapQueuedStart(currentItemResult.rows[0]) : null;
        return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item: currentItem, code: "queue_revision_conflict" };
      }
      if (session.active_run_id) {
        return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item: null, code: "turn_not_idle" };
      }
      if (input.explicitStart !== true) {
        const completed = await tx.query<AdmissionRow>(READ_CURRENT_COMPLETED_TURN_SQL, [input.sessionId]);
        if (!completed.rows[0]) {
          return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item: null, code: "turn_not_idle" };
        }
      }
      if (state.paused === true && input.explicitStart !== true) {
        const currentItemResult = await tx.query<AdmissionRow>(READ_QUEUED_START_SQL, [
          input.sessionId, input.userId, input.threadId, input.workspaceId, input.itemId,
        ]);
        const currentItem = currentItemResult.rows[0] ? mapQueuedStart(currentItemResult.rows[0]) : null;
        return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item: currentItem, code: "queue_paused" };
      }
      const itemResult = await tx.query<AdmissionRow>(READ_QUEUED_START_FOR_UPDATE_SQL, [
        input.sessionId, input.userId, input.threadId, input.workspaceId, input.itemId,
      ]);
      const queued = itemResult.rows[0];
      if (!queued || queued.delivery !== "queue" || queued.state !== "pending" || numberValue(queued.version, "version") !== input.expectedVersion) {
        const code = queued && queued.state !== "pending" ? "queue_item_consumed" : "queue_item_changed";
        const item = queued ? mapQueuedStart(queued) : null;
        return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item, code };
      }
      assertQueuedUser(queued.client_input_id);
      const workspaceId = input.workspaceId;
      if (typeof workspaceId !== "string" || !workspaceId) throw new TurnAdmissionConflictError(
        "New queued admission requires an owned workspace", "workspace_conflict");
      if (input.executionRoute === "native") await this.assertNativeRootSelectionWithin(tx, { ...input, workspaceId });
      return this.withProviderBinding<ReserveQueuedStartResult>(tx, {
        userId: input.userId, workspaceId, sessionId: input.sessionId,
        threadId: input.threadId, runId: input.runId, turnId: input.turnId, runAttemptId: input.runAttemptId,
      }, input, async (tx, binding) => {
        const startedReceipt = {
          status: "started",
          itemId: input.itemId,
          turnId: input.turnId,
          runAttemptId: input.runAttemptId,
          runId: input.runId,
        };
        const claimed = await tx.query<AdmissionRow>(CLAIM_QUEUED_START_SQL, [
          input.sessionId,
          input.itemId,
          input.expectedVersion,
          JSON.stringify(startedReceipt),
        ]);
        if (!claimed.rows[0]) {
          return { status: "conflict", admission: null, revision: currentRevision, acceptedInput: null, promptMessageId: null, run: null, item: null, code: "queue_item_changed" };
        }
        if (input.explicitStart === true && state.paused === true) {
          await tx.query(CLEAR_THREAD_INPUT_PAUSE_SQL, [input.sessionId]);
        }
        const inserted = await tx.query<AdmissionRow>(INSERT_RESERVED_SQL, [
          input.sessionId,
          clientMessageId,
          input.threadId,
          input.turnId,
          input.runAttemptId,
          input.runId,
          input.workspaceId,
          null,
          null,
          null,
          null,
        ]);
        await this.captureHarnessSelection(tx, input, mapAdmission(requiredRow(inserted.rows[0])));
        const orderResult = await tx.query<AdmissionRow>(ALLOCATE_ADMISSION_ORDER_SQL, [input.sessionId]);
        const admissionOrder = numberValue(orderResult.rows[0]?.admission_order, "admission_order");
        const run = await new PostgresRunRepository(tx).ensureRun({
          id: input.runId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          status: "running",
          mode: input.mode,
          providerId: binding?.providerId ?? input.providerId,
          modelId: binding?.modelId ?? input.modelId,
          branch: input.branch,
        });
        const prompt = await new PostgresTranscriptRepository(tx, undefined, true).appendMessage({
          sessionId: input.sessionId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          threadId: input.threadId,
          taskId: input.taskId,
          activeRunId: input.runId,
          mode: input.mode,
          status: "running",
          runId: input.runId,
          role: "user",
          clientMessageId,
          dedupeKey,
          parts: input.promptMessage.parts,
        });
        await tx.query(BIND_PROMPT_TURN_IDENTITY_SQL, [input.sessionId, prompt.id, input.turnId, input.runAttemptId]);
        const activated = await tx.query<AdmissionRow>(ACTIVATE_QUEUED_SESSION_SQL, [input.sessionId, input.runId, input.turnId]);
        if (!activated.rows[0]) throw new TurnAdmissionConflictError("Conversation became active before queued admission", "session_active_conflict");
        const promoted = await tx.query<AdmissionRow>(PROMOTE_ADMISSION_SQL, [input.sessionId, clientMessageId, input.requestFingerprint, admissionOrder, binding === null ? null : JSON.stringify(binding)]);
        const revisionResult = await tx.query<AdmissionRow>(READ_THREAD_INPUT_REVISION_SQL, [input.sessionId]);
        const item = mapQueuedStart(claimed.rows[0]);
        return {
          status: "admitted",
          admission: mapAdmission(requiredRow(promoted.rows[0])),
          revision: numberValue(revisionResult.rows[0]?.revision, "thread_input_revision"),
          acceptedInput: { inputId: item.itemId, clientInputId: item.clientInputId },
          promptMessageId: prompt.id,
          run,
          item,
        };
      });
    });
  }

  async admitContinuation(input: AdmitContinuationInput): Promise<{ admission: TurnAdmissionRecord; run: import("../runs/types.js").RunRecord }> {
    input = structuredClone(input);
    validateHarnessCapture(input);
    return await this.client.transaction(async (tx) => {
      const sessionResult = await tx.query<AdmissionRow>(LOCK_OWNED_SESSION_SQL, [input.sessionId, input.userId, input.runId]);
      const session = sessionResult.rows[0];
      if (!session) throw new TurnAdmissionConflictError("Owned conversation not found", "session_not_found");
      assertOwnedTaskScope(session, input.userId, input.taskId);
      if (resolveEstablishedWorkspace(session) !== input.workspaceId) {
        throw new TurnAdmissionConflictError("Conversation workspace does not match", "workspace_conflict");
      }
      if (session.thread_id !== input.threadId) {
        throw new TurnAdmissionConflictError("Conversation thread does not match", "thread_scope_conflict");
      }
      await assertQueuedRoot(tx, input, input.originalPromptId);
      const continuation = await tx.query<AdmissionRow>(READ_CONTINUATION_TARGET_FOR_COMMAND_SQL, [
        input.sessionId,
        input.continuationOfTurnId,
        input.continuationTerminalSequence,
        input.originalPromptId,
        input.clientMessageId,
      ]);
      if (!continuation.rows[0]) {
        throw new TurnAdmissionConflictError("Resume target is no longer the latest interrupted turn", "continuation_target_conflict");
      }
      const existingResult = await tx.query<AdmissionRow>(LOCK_ADMISSION_SQL, [input.sessionId, input.clientMessageId]);
      let existingRow = existingResult.rows[0];
      if (!existingRow) {
        const reserved = await tx.query<AdmissionRow>(INSERT_RESERVED_SQL, [
          input.sessionId,
          input.clientMessageId,
          input.threadId,
          input.turnId,
          input.runAttemptId,
          input.runId,
          input.workspaceId,
          null,
          input.continuationOfTurnId,
          input.originalPromptId,
          input.continuationTerminalSequence,
        ]);
        existingRow = requiredRow(reserved.rows[0]);
      }
      const existing = mapAdmission(existingRow);
      if (
        existing.turnId !== input.turnId || existing.runAttemptId !== input.runAttemptId || existing.runId !== input.runId ||
        existing.userId !== input.userId || existing.workspaceId !== input.workspaceId ||
        existing.continuationOfTurnId !== input.continuationOfTurnId || existing.originalPromptId !== input.originalPromptId ||
        existing.continuationTerminalSequence !== input.continuationTerminalSequence
      ) throw new TurnAdmissionConflictError("Continuation admission identity does not match", "identity_conflict");
      await assertQueuedRoot(tx, existing, existing.originalPromptId);
      await this.captureHarnessSelection(tx, input, existing);
      if (existing.state === "admitted") {
        if (existing.requestFingerprint !== input.requestFingerprint) throw new TurnAdmissionConflictError("Admitted continuation fingerprint does not match", "fingerprint_conflict");
        const run = await new PostgresRunRepository(tx).getRun(input.runId, input.userId);
        if (!run) throw new TurnAdmissionConflictError("Admitted run projection is missing", "run_projection_missing");
        return { admission: existing, run };
      }
      if (input.executionRoute === "native" && continuation.rows[0].harness_admission_receipt_json != null &&
          parseHarnessAdmissionReceipt(continuation.rows[0].harness_admission_receipt_json).capture.selection !== null)
        throw new TurnAdmissionConflictError("The frozen hosted harness execution is unavailable", "hosted_harness_execution_unavailable");
      return this.withProviderBinding(tx, admissionBindingScope(existing), input, async (tx, binding) => {
        const orderResult = await tx.query<AdmissionRow>(ALLOCATE_ADMISSION_ORDER_SQL, [input.sessionId]);
        const admissionOrder = numberValue(orderResult.rows[0]?.admission_order, "admission_order");
        const run = await new PostgresRunRepository(tx).ensureRun({
          id: input.runId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          status: input.runStatus ?? "running",
          mode: input.mode,
          providerId: binding?.providerId ?? input.providerId,
          modelId: binding?.modelId ?? input.modelId,
          branch: input.branch,
        });
        const activated = await tx.query<AdmissionRow>(ACTIVATE_CONTINUATION_SESSION_SQL, [input.sessionId, input.runId, input.turnId, input.continuationOfTurnId]);
        if (!activated.rows[0]) throw new TurnAdmissionConflictError("Conversation has an active or different current turn", "continuation_target_conflict");
        const updated = await tx.query<AdmissionRow>(PROMOTE_ADMISSION_SQL, [input.sessionId, input.clientMessageId, input.requestFingerprint, admissionOrder, binding === null ? null : JSON.stringify(binding)]);
        return { admission: mapAdmission(requiredRow(updated.rows[0])), run };
      });
    });
  }

  async getInterruptedTarget(input: InterruptedTurnTargetInput): Promise<InterruptedTurnTarget | null> {
    const result = await this.client.query<AdmissionRow>(READ_INTERRUPTED_TARGET_SQL, [
      input.sessionId,
      input.userId,
      input.workspaceId,
      input.threadId,
      input.turnId,
      input.runAttemptId,
      input.terminalSequence,
      input.clientMessageId,
      userIdFromExternalId(input.userId),
    ]);
    const row = result.rows[0];
    if (!row) return null;
    const admission = mapAdmission(row);
    if (admission.harnessSelection?.selection)
      throw new TurnAdmissionConflictError("The frozen hosted harness execution is unavailable", "hosted_harness_execution_unavailable");
    const run = await new PostgresRunRepository(this.client).getRun(requiredString(row.source_run_id, "source_run_id"), input.userId);
    if (!run) return null;
    return {
      admission,
      originalPromptId: requiredString(row.canonical_prompt_id, "canonical_prompt_id"),
      prompt: { text: requiredPossiblyEmptyString(row.prompt_text, "prompt_text"), parts: parseJsonArray(row.prompt_parts) as InterruptedTurnTarget["prompt"]["parts"] },
      run,
      terminalEvent: jsonValue(row.terminal_event_json),
      resumeArtifactEvent: jsonValue(row.resume_artifact_event_json),
      snapshotEvent: jsonValue(row.snapshot_event_json),
    };
  }

  async admitWithPrompt(
    input: AdmitTurnWithPromptInput,
  ): Promise<{ admission: TurnAdmissionRecord; promptMessageId: string; run: import("../runs/types.js").RunRecord }> {
    input = structuredClone(input);
    validateHarnessCapture(input);
    return await this.client.transaction(async (tx) => {
      const sessionResult = await tx.query<AdmissionRow>(LOCK_OWNED_SESSION_SQL, [
        input.sessionId,
        input.userId,
        input.runId,
      ]);
      const session = sessionResult.rows[0];
      if (!session) throw new TurnAdmissionConflictError("Owned conversation not found", "session_not_found");
      assertOwnedTaskScope(session, input.userId, input.taskId);
      const establishedWorkspace = resolveEstablishedWorkspace(session);
      if (establishedWorkspace !== input.workspaceId) {
        throw new TurnAdmissionConflictError("Conversation workspace does not match", "workspace_conflict");
      }
      const existingResult = await tx.query<AdmissionRow>(LOCK_ADMISSION_SQL, [
        input.sessionId,
        input.clientMessageId,
      ]);
      const existingRow = existingResult.rows[0];
      if (!existingRow) throw new TurnAdmissionConflictError("Reserved turn admission not found", "admission_not_found");
      const existing = mapAdmission(existingRow);
      if (
        existing.turnId !== input.turnId ||
        existing.runAttemptId !== input.runAttemptId ||
        existing.runId !== input.runId ||
        existing.userId !== input.userId ||
        existing.workspaceId !== input.workspaceId
      ) {
        throw new TurnAdmissionConflictError("Turn admission identity does not match", "identity_conflict");
      }
      await assertQueuedRoot(tx, existing, existing.originalPromptId);
      await this.captureHarnessSelection(tx, input, existing);
      if (existing.state === "admitted") {
        if (existing.requestFingerprint !== input.requestFingerprint) {
          throw new TurnAdmissionConflictError("Admitted prompt fingerprint does not match", "fingerprint_conflict");
        }
        const message = await tx.query<AdmissionRow>(READ_PROMPT_BY_DEDUPE_SQL, [input.sessionId, input.promptMessage.dedupeKey]);
        const promptMessageId = message.rows[0]?.prompt_message_id;
        if (typeof promptMessageId !== "string") {
          throw new TurnAdmissionConflictError("Admitted prompt projection is missing and needs recovery", "prompt_projection_missing");
        }
        const run = await new PostgresRunRepository(tx).getRun(input.runId, input.userId);
        if (!run) throw new TurnAdmissionConflictError("Admitted run projection is missing", "run_projection_missing");
        return { admission: existing, promptMessageId, run };
      }
      if (existing.revisionOfTurnId) {
        const revisionResult = await tx.query<AdmissionRow>(READ_REVISION_TURN_SQL, [
          input.sessionId,
          existing.revisionOfTurnId,
        ]);
        if (!revisionResult.rows[0]?.terminal_turn_id) {
          throw new TurnAdmissionConflictError("Revision target is no longer the current terminal turn", "revision_target_not_current");
        }
      }

      if (input.executionRoute === "native" && existing.continuationOfTurnId === null) {
        if (existing.workspaceId === null) throw new TurnAdmissionConflictError("Owned workspace is required", "workspace_conflict");
        await this.assertNativeRootSelectionWithin(tx, { ...input, workspaceId: existing.workspaceId, threadId: existing.threadId });
      }
      return this.withProviderBinding(tx, admissionBindingScope(existing), input, async (tx, binding) => {
        const orderResult = await tx.query<AdmissionRow>(ALLOCATE_ADMISSION_ORDER_SQL, [input.sessionId]);
        const admissionOrderValue = orderResult.rows[0]?.admission_order;
        if (admissionOrderValue === undefined || admissionOrderValue === null) {
          throw new TurnAdmissionConflictError("Unable to allocate admission order", "admission_order_unavailable");
        }
        const admissionOrder = Number(admissionOrderValue);

        const run = await new PostgresRunRepository(tx).ensureRun({
          id: input.runId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          status: input.runStatus ?? "running",
          mode: input.mode,
          providerId: binding?.providerId ?? input.providerId,
          modelId: binding?.modelId ?? input.modelId,
          branch: input.branch,
        });
        const prompt = await new PostgresTranscriptRepository(tx, undefined, true).appendMessage({
          sessionId: input.sessionId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          threadId: existing.threadId,
          taskId: input.taskId,
          activeRunId: input.runId,
          // A report runs in Plan but does not change the user's next turn.
          mode: cloudReportSender(existing.clientMessageId) ? null : input.mode,
          status: "running",
          runId: input.runId,
          role: input.promptMessage.role,
          clientMessageId: input.promptMessage.clientMessageId,
          dedupeKey: input.promptMessage.dedupeKey,
          parts: input.promptMessage.parts,
        });
        await tx.query(BIND_PROMPT_TURN_IDENTITY_SQL, [
          input.sessionId,
          prompt.id,
          input.turnId,
          input.runAttemptId,
        ]);
        await tx.query(SET_CURRENT_SESSION_TURN_SQL, [input.sessionId, input.runId, input.turnId]);
        const updated = await tx.query<AdmissionRow>(PROMOTE_ADMISSION_SQL, [
          input.sessionId,
          input.clientMessageId,
          input.requestFingerprint,
          admissionOrder,
          binding === null ? null : JSON.stringify(binding),
        ]);
        return { admission: mapAdmission(requiredRow(updated.rows[0])), promptMessageId: prompt.id, run };
      });
    });
  }

  private async captureHarnessSelection(
    tx: SqlClient,
    input: Pick<AdmitTurnWithPromptInput, "executionRoute" | "harnessSelection" | "harnessEnvironmentId" |
      "userId" | "sessionId" | "requestFingerprint"> & { readonly workspaceId: string | null },
    admission: TurnAdmissionRecord,
  ): Promise<void> {
    const requested = validateHarnessCapture(input);
    if (requested === null) {
      if (admission.harnessSelection != null)
        throw new TurnAdmissionConflictError("Frozen harness selection cannot be omitted", "harness_selection_conflict");
      return;
    }
    const { capture, environmentId } = requested;
    if (admission.state === "admitted" && admission.requestFingerprint !== input.requestFingerprint)
      throw new TurnAdmissionConflictError("Admitted request fingerprint does not match", "fingerprint_conflict");
    await new PostgresHarnessControlPlaneRepository(tx).captureAdmissionSelection(tx, {
      scope: { userId: input.userId, workspaceId: requested.workspaceId, environmentId },
      sessionId: input.sessionId, threadId: admission.threadId, turnId: admission.turnId,
      capture, expectedEnvironmentId: environmentId, requestFingerprint: input.requestFingerprint, admitted: admission.state === "admitted",
    });
  }

  private withProviderBinding<T>(
    client: SqlClient,
    scope: NativeProviderBindingScope,
    input: Pick<NativeProviderAdmissionCaptureInput, "executionRoute" | "providerId" | "modelId">,
    commit: (client: SqlClient, binding: NativeProviderBinding | null) => Promise<T>,
  ): Promise<T> {
    scope = Object.freeze(NativeProviderBindingScopeSchema.parse(scope));
    const route = NativeProviderAdmissionRouteSchema.safeParse(input.executionRoute);
    if (!route.success) throw new TurnAdmissionConflictError(
      "New admission requires an explicit execution route", "native_provider_binding_required");
    const explicitProvider = input.providerId !== undefined && input.providerId !== null;
    const explicitModel = input.modelId !== undefined && input.modelId !== null;
    if (route.data === "native" && explicitProvider !== explicitModel) {
      throw new TurnAdmissionConflictError(
        "Native provider and model must be selected together", "native_provider_binding_conflict");
    }
    if (!this.nativeProviderCapture) {
      if (route.data === "delegated") return commit(client, null);
      throw new TurnAdmissionConflictError(
        "Native credential capture is unavailable", "native_provider_binding_required");
    }
    const captured: NativeProviderAdmissionCaptureInput = Object.freeze({ scope, executionRoute: route.data,
      providerId: input.providerId, modelId: input.modelId });
    return this.nativeProviderCapture.withBinding(client, captured, async (boundClient, candidate) => {
      if (boundClient !== client) throw new TurnAdmissionConflictError(
        "Native capture changed the admission transaction", "native_provider_binding_conflict");
      if (route.data === "delegated") {
        if (candidate !== null) throw new TurnAdmissionConflictError(
          "Delegated admission cannot select Native credentials", "native_provider_binding_conflict");
        return commit(boundClient, null);
      }
      const binding = parseNativeProviderBindingForAdmission(candidate, scope);
      if (explicitProvider && (binding.providerId !== input.providerId || binding.modelId !== input.modelId)) {
        throw new TurnAdmissionConflictError(
          "Native binding differs from the admitted provider or model", "native_provider_binding_conflict");
      }
      return commit(boundClient, binding);
    });
  }

  async getByTurnId(turnId: string): Promise<TurnAdmissionRecord | null> {
    const result = await this.client.query<AdmissionRow>(READ_BY_TURN_SQL, [turnId]);
    return result.rows[0] ? mapAdmission(result.rows[0]) : null;
  }

  async getBySessionAndClientMessage(
    sessionId: string,
    clientMessageId: string,
  ): Promise<TurnAdmissionRecord | null> {
    const result = await this.client.query<AdmissionRow>(READ_SESSION_CLIENT_SQL, [sessionId, clientMessageId]);
    return result.rows[0] ? mapAdmission(result.rows[0]) : null;
  }

  async getBySessionAndRunId(
    sessionId: string,
    runId: string,
  ): Promise<TurnAdmissionRecord | null> {
    const result = await this.client.query<AdmissionRow>(READ_SESSION_RUN_SQL, [sessionId, runId]);
    return result.rows[0] ? mapAdmission(result.rows[0]) : null;
  }

  async withStartupLock<T>(runAttemptId: string, issue: () => Promise<T>): Promise<T> {
    return this.client.transaction(async tx => {
      await lockStartup(tx, runAttemptId);
      return issue();
    });
  }

  async claimExecution(input: {
    turnId: string;
    runAttemptId: string;
    runId: string;
    sessionId: string;
    userId: string;
    workspaceId: string;
    threadId: string;
    claimId: string;
    purpose?: "execute" | "no_exposure_settlement" | "confirm_no_exposure_settlement" | "reconcile_handoff" | "retire_handoff";
  }, confirmOwnership: (state: "pending" | "committed") => Promise<void>): Promise<{
    status: "claimed" | "committed" | "rolled_back" | "already_claimed" | "recovery_required" | "settled" | "conflict";
    admission: TurnAdmissionRecord | null;
  }> {
    input = structuredClone(input);
    return await this.client.transaction(async (tx) => {
      await lockStartup(tx, input.runAttemptId);
      // Admission publication already locks the conversation first. Claims use
      // that same order, before inspecting either admission or credential state.
      const session = await tx.query(LOCK_CLAIM_SESSION_SQL, [input.sessionId, input.userId]);
      if (!session.rows[0]) return { status: "conflict", admission: null };
      const result = await tx.query<AdmissionRow>(LOCK_ADMISSION_BY_TURN_SQL, [input.turnId]);
      const row = result.rows[0];
      if (!row) return { status: "conflict", admission: null };
      const admission = mapAdmission(row);
      if (
        admission.state !== "admitted" ||
        admission.turnId !== input.turnId ||
        admission.runAttemptId !== input.runAttemptId ||
        admission.runId !== input.runId ||
        admission.sessionId !== input.sessionId ||
        admission.userId !== input.userId ||
        admission.workspaceId !== input.workspaceId ||
        admission.threadId !== input.threadId
      ) return { status: "conflict", admission };
      // Runtime handoffs use UUIDs. Reserve a disjoint, reproducible identity
      // for provider-free settlement, including after a lost COMMIT response.
      const settlement = input.purpose === "no_exposure_settlement";
      const confirming = input.purpose === "confirm_no_exposure_settlement";
      if (settlement || confirming) {
        if (input.claimId !== `settlement:${input.runAttemptId}`) return { status: "conflict", admission };
        if (confirming) {
          if (row.execution_claim_id !== input.claimId || row.execution_claimed_at == null)
            return { status: "conflict", admission };
          // Canonical terminal append settles the admission in the same transaction.
          if (admission.executionState === "settled") {
            const terminal = await tx.query(
              `SELECT 1 FROM canonical_lifecycle_events
               WHERE turn_id = $1 AND run_attempt_id = $2 AND thread_id = $3
                 AND event_type IN ('turn.completed', 'turn.failed', 'turn.interrupted') LIMIT 1`,
              [input.turnId, input.runAttemptId, input.threadId],
            );
            return { status: terminal.rows.length ? "settled" : "conflict", admission };
          }
          return { status: admission.executionState === "recovery_required" ? "committed" : "conflict", admission };
        }
        if (row.execution_claim_id != null || row.execution_claimed_at != null)
          return { status: "conflict", admission };
      } else if (input.claimId.startsWith("settlement:")) {
        return { status: "conflict", admission };
      }
      const reconcile = input.purpose === "reconcile_handoff";
      const retire = input.purpose === "retire_handoff";
      if (admission.executionState === "settled" || admission.executionState === "recovery_required") {
        // Stop can fence a pending row without ever granting execution. Neither
        // Stop nor terminal append clears a committed claim. Only an explicitly
        // unclaimed row permits rollback disposal under the attempt lock.
        if ((reconcile || retire) && admission.harnessSelection?.selection == null &&
            row.execution_claim_id === null && row.execution_claimed_at === null) {
          await confirmOwnership("pending");
        }
        return { status: admission.executionState, admission };
      }
      // Cleanup cannot acquire a claim or resume a runtime, even on a stale read.
      if (retire) return { status: "conflict", admission };
      if (reconcile && admission.executionState === "running" && row.execution_claim_id === input.claimId) {
        // A lost COMMIT acknowledgement is not a rollback. Only the original
        // claimant can verify its live limiter receipt and finish this handoff.
        await confirmOwnership("committed");
        return { status: "committed", admission };
      }
      if (admission.executionState !== "pending") {
        return { status: "already_claimed", admission };
      }
      // No qualified hosted launch/custody composition is installed here yet.
      // A frozen delegated receipt must never fall through into Native capture.
      // The separate provider-free failure owner may still settle an unstarted
      // attempt, using this sole claim authority without projecting a secret.
      if (admission.harnessSelection?.selection != null && !settlement) {
        throw new TurnAdmissionConflictError(
          "The selected hosted harness execution is unavailable",
          "hosted_harness_execution_unavailable",
        );
      }
      // The original transaction has finished and the exact admission is
      // still pending. Dispose its unused grant under the acquisition lock
      // before taking a settlement-only claim, even if that write later fails.
      if (reconcile) {
        if (row.execution_claim_id != null) return { status: "conflict", admission };
        await confirmOwnership("pending");
      }
      const claimed = await tx.query<AdmissionRow>(CLAIM_EXECUTION_SQL, [
        input.turnId,
        input.claimId,
        // A settlement owner must never appear to be a running executor.
        settlement ? "recovery_required" : "running",
      ]);
      const receipt = mapAdmission(requiredRow(claimed.rows[0]));
      // The update is provisional. A failed generation check or transfer rolls
      // it back. No replacement can acquire the attempt until commit/rollback.
      if (reconcile) return { status: "rolled_back", admission: receipt };
      await confirmOwnership("pending");
      return { status: "claimed", admission: receipt };
    });
  }

  async hasRecoveryClaim(input: { turnId: string; runAttemptId: string; claimId: string | null }): Promise<boolean> {
    const result = await this.client.query(
      `SELECT turn_id FROM canonical_turn_admissions
       WHERE turn_id = $1 AND run_attempt_id = $2
         AND execution_claim_id IS NOT DISTINCT FROM $3::text
         AND ($3::text IS NOT NULL OR execution_claimed_at IS NULL)
         AND admission_state = 'admitted' AND execution_state = 'recovery_required'`,
      [input.turnId, input.runAttemptId, input.claimId],
    );
    return result.rows.length === 1;
  }

  async markRecoveryRequired(input: { turnId: string; claimId: string }): Promise<boolean> {
    const result = await this.client.query<AdmissionRow>(MARK_RECOVERY_REQUIRED_SQL, [input.turnId, input.claimId]);
    return result.rows.length > 0;
  }

  async markRecoveryRequiredForUnownedStop(input: {
    userId: string; sessionId: string; workspaceId: string; runId: string;
    threadId: string; turnId: string; runAttemptId: string;
  }): Promise<boolean> {
    // One guarded UPDATE takes the existing admission row lock. This records
    // uncertainty, never new execution authority or positive resource closure.
    const result = await this.client.query(MARK_UNOWNED_STOP_RECOVERY_SQL, [
      input.userId, input.sessionId, input.workspaceId, input.runId,
      input.threadId, input.turnId, input.runAttemptId,
    ]);
    return result.rows.length > 0;
  }
}

function mapAdmission(row: AdmissionRow): TurnAdmissionRecord {
  const admission: TurnAdmissionRecord = {
    nativeProviderBinding: null,
    userId: requiredString(row.owner_user_id, "owner_user_id"),
    sessionId: requiredString(row.session_id, "session_id"),
    clientMessageId: requiredString(row.client_message_id, "client_message_id"),
    threadId: requiredString(row.thread_id, "thread_id"),
    turnId: requiredString(row.turn_id, "turn_id"),
    runAttemptId: requiredString(row.run_attempt_id, "run_attempt_id"),
    runId: requiredString(row.run_id, "run_id"),
    workspaceId: row.workspace_id ?? null,
    revisionOfTurnId: row.revision_of_turn_id ?? null,
    continuationOfTurnId: row.continuation_of_turn_id ?? null,
    originalPromptId: row.original_prompt_id ?? null,
    continuationTerminalSequence: row.continuation_terminal_sequence == null
      ? null
      : Number(row.continuation_terminal_sequence),
    state: row.admission_state ?? "reserved",
    executionState: row.execution_state ?? "pending",
    requestFingerprint: row.request_fingerprint ?? null,
    admissionOrder: row.admission_order == null ? null : Number(row.admission_order),
    createdAt: iso(row.created_at),
    admittedAt: row.admitted_at ? iso(row.admitted_at) : null,
  };
  if (row.native_provider_binding_json !== null && row.native_provider_binding_json !== undefined) {
    admission.nativeProviderBinding = parseNativeProviderBindingForAdmission(
      jsonValue(row.native_provider_binding_json), admissionBindingScope(admission),
    );
  }
  if (row.harness_admission_receipt_json !== null && row.harness_admission_receipt_json !== undefined) {
    const receipt = parseHarnessAdmissionReceipt(row.harness_admission_receipt_json);
    if (receipt.requestFingerprint !== admission.requestFingerprint ||
        (receipt.capture.selection !== null && admission.nativeProviderBinding !== null))
      throw new TurnAdmissionConflictError("Stored harness receipt differs from its admission", "harness_selection_conflict");
    const binding = receipt.binding;
    if (binding && (admission.workspaceId === null || binding.userId !== userIdFromExternalId(admission.userId) ||
        binding.workspaceId !== workspaceIdFromExternalId(admission.workspaceId) || binding.threadId !== admission.threadId ||
        binding.runId !== admission.runId || binding.turnId !== admission.turnId || binding.runAttemptId !== admission.runAttemptId))
      throw new TurnAdmissionConflictError("Stored harness binding differs from its admission scope", "harness_selection_conflict");
    admission.harnessSelection = receipt.capture;
    admission.harnessAdmissionReceipt = receipt;
  }
  return admission;
}

function validateHarnessCapture(input: Pick<AdmitTurnWithPromptInput,
  "executionRoute" | "harnessSelection" | "harnessEnvironmentId"> & { readonly workspaceId: string | null }) {
  if (input.harnessSelection === undefined) return null;
  const capture = HarnessAdmissionSelectionSchema.parse(input.harnessSelection);
  const route = NativeProviderAdmissionRouteSchema.safeParse(input.executionRoute);
  if (!route.success || (route.data === "native") !== (capture.selection === null))
    throw new TurnAdmissionConflictError("Harness capture does not match the explicit execution route", "harness_selection_conflict");
  if (!input.workspaceId || !input.harnessEnvironmentId || capture.environmentId !== input.harnessEnvironmentId)
    throw new TurnAdmissionConflictError("Harness capture does not match trusted placement", "harness_selection_conflict");
  return { capture, environmentId: input.harnessEnvironmentId, workspaceId: input.workspaceId };
}

function admissionBindingScope(admission: TurnAdmissionRecord): NativeProviderBindingScope {
  return NativeProviderBindingScopeSchema.parse({
    userId: admission.userId, workspaceId: admission.workspaceId, sessionId: admission.sessionId,
    threadId: admission.threadId, runId: admission.runId, turnId: admission.turnId, runAttemptId: admission.runAttemptId,
  });
}

function requiredRow(row: AdmissionRow | undefined): AdmissionRow {
  if (!row) throw new Error("Turn admission write returned no row");
  return row;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Missing ${field}`);
  return value;
}

function requiredPossiblyEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Missing ${field}`);
  return value;
}

function numberValue(value: unknown, field: string): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed)) throw new Error(`Missing ${field}`);
  return parsed;
}

function jsonValue(value: unknown): import("@repo/shared-types").JsonValue {
  if (typeof value === "string") {
    try { return JSON.parse(value) as import("@repo/shared-types").JsonValue; } catch { return null; }
  }
  return (value ?? null) as import("@repo/shared-types").JsonValue;
}

function parseJsonArray(value: unknown): unknown[] {
  const parsed = typeof value === "string" ? jsonValue(value) : value;
  return Array.isArray(parsed) ? parsed : [];
}

function assertSameAdmissionReservation(
  record: TurnAdmissionRecord,
  input: ReserveQueuedStartInput,
  clientMessageId: string,
): void {
  if (
    record.clientMessageId !== clientMessageId || record.turnId !== input.turnId ||
    record.runAttemptId !== input.runAttemptId || record.runId !== input.runId ||
    record.workspaceId !== input.workspaceId || record.threadId !== input.threadId ||
    record.revisionOfTurnId !== (input.revisionOfTurnId ?? null) ||
    record.continuationOfTurnId !== null || record.originalPromptId !== null ||
    record.continuationTerminalSequence !== null
  ) throw new TurnAdmissionConflictError("Queued input is already reserved for a different turn identity", "client_message_conflict");
}

function assertQueuedUser(id: unknown) {
  if (!EnqueueThreadInputCommandSchema.shape.clientInputId.safeParse(id).success)
    throw new TurnAdmissionConflictError("Worker messages cannot start queued turns", "thread_scope_conflict");
}

// An interrupted queue turn retains only its synthetic prompt ID. Verify the
// original input and started receipt even on a second or subsequent resume.
async function assertQueuedRoot(tx: SqlClient,
  scope: Pick<TurnAdmissionRecord, "sessionId" | "threadId" | "workspaceId" | "userId">,
  promptId: string | null,
) {
  if (!promptId?.startsWith("thread-input:")) return;
  const itemId = promptId.slice("thread-input:".length);
  const root = (await tx.query<AdmissionRow>(READ_SESSION_CLIENT_SQL, [scope.sessionId, promptId])).rows[0];
  const row = (await tx.query<AdmissionRow>(READ_QUEUED_START_SQL, [
    scope.sessionId, scope.userId, scope.threadId, scope.workspaceId, itemId,
  ])).rows[0];
  const item = row && mapQueuedStart(row);
  const receipt = item?.receipt;
  if (!root || !item || row?.delivery !== "queue" || row.state !== "consumed" ||
      receipt?.status !== "started" || receipt.itemId !== itemId || root.admission_state !== "admitted" ||
      root.thread_id !== scope.threadId || root.workspace_id !== scope.workspaceId ||
      root.turn_id !== receipt.turnId || root.run_attempt_id !== receipt.runAttemptId || root.run_id !== receipt.runId)
    throw new TurnAdmissionConflictError("Queued prompt has no matching user admission", "continuation_target_conflict");
  assertQueuedUser(item.clientInputId);
}

function mapQueuedStart(row: AdmissionRow): NonNullable<ReserveQueuedStartResult["item"]> {
  const content = jsonValue(row.content_json);
  const contentRecord = typeof content === "object" && content !== null && !Array.isArray(content) ? content as Record<string, unknown> : {};
  const parsed = ThreadInputQueueItemSchema.parse({
    itemId: requiredString(row.id, "thread_input_id"),
    clientInputId: requiredString(row.client_input_id, "client_input_id"),
    order: numberValue(row.order_number, "thread_input_order"),
    version: numberValue(row.version, "thread_input_version"),
    state: row.state,
    delivery: row.delivery,
    targetTurnId: row.target_turn_id ?? null,
    targetRunAttemptId: row.target_run_attempt_id ?? null,
    text: typeof contentRecord.text === "string" ? contentRecord.text : "",
    mediaRefs: Array.isArray(contentRecord.mediaRefs) ? contentRecord.mediaRefs : [],
    configuration: jsonValue(row.configuration_json),
    receipt: row.receipt_json == null ? null : jsonValue(row.receipt_json),
  });
  return {
    itemId: parsed.itemId,
    clientInputId: parsed.clientInputId,
    version: parsed.version,
    text: parsed.text,
    mediaRefs: parsed.mediaRefs,
    configuration: parsed.configuration,
    receipt: parsed.receipt,
  };
}

function iso(value: string | Date | undefined): string {
  if (!value) throw new Error("Missing admission timestamp");
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const LOCK_OWNED_SESSION_SQL = `SELECT s.task_id, s.thread_id, s.workspace_id AS session_workspace_id, s.current_turn_id, s.active_run_id, t.user_id AS task_user_id, t.workspace_id AS task_workspace_id, r.user_id AS run_user_id, r.session_id AS run_session_id, r.workspace_id AS run_workspace_id FROM sessions s LEFT JOIN tasks t ON t.id = s.task_id LEFT JOIN runs r ON r.id = $3 WHERE s.id = $1 AND s.user_id = $2 FOR UPDATE OF s`;
const BIND_SESSION_THREAD_SQL = `UPDATE sessions SET thread_id = COALESCE(thread_id,$3), workspace_id = COALESCE(workspace_id,$4), thread_binding_source = COALESCE(thread_binding_source,'runtime_admission'), updated_at = now() WHERE id = $1 AND user_id = $2 AND (thread_id IS NULL OR thread_id = $3) AND (workspace_id IS NULL OR workspace_id IS NOT DISTINCT FROM $4)`;
const BIND_SESSION_WORKSPACE_SQL = `UPDATE sessions SET workspace_id = $3, updated_at = now() WHERE id = $1 AND user_id = $2 AND workspace_id IS NULL`;
const BIND_OWNED_RUN_WORKSPACE_SQL = `UPDATE runs SET workspace_id = $4, updated_at = now() WHERE id = $1 AND user_id = $2 AND session_id = $3 AND workspace_id IS NULL`;
const READ_SESSION_CLIENT_SQL = `SELECT a.*, s.user_id AS owner_user_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id WHERE a.session_id = $1 AND a.client_message_id = $2`;
const READ_REVISION_TURN_SQL = `SELECT a.turn_id, terminal.turn_id AS terminal_turn_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id LEFT JOIN LATERAL (SELECT turn_id FROM canonical_lifecycle_events e WHERE e.turn_id = a.turn_id AND e.event_type IN ('turn.completed','turn.failed','turn.interrupted') ORDER BY e.sequence DESC LIMIT 1) terminal ON TRUE WHERE a.session_id = $1 AND a.turn_id = $2 AND a.admission_state = 'admitted' AND s.current_turn_id = a.turn_id AND NOT EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.revision_of_turn_id = a.turn_id AND child.admission_state = 'admitted')`;
const INSERT_RESERVED_SQL = `INSERT INTO canonical_turn_admissions (session_id, client_message_id, thread_id, turn_id, run_attempt_id, run_id, workspace_id, revision_of_turn_id, continuation_of_turn_id, original_prompt_id, continuation_terminal_sequence, admission_state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'reserved') RETURNING *, (SELECT user_id FROM sessions WHERE id = $1) AS owner_user_id`;
const READ_CONTINUATION_TARGET_SQL = `SELECT a.turn_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id JOIN canonical_lifecycle_events terminal ON terminal.turn_id = a.turn_id AND terminal.event_type = 'turn.interrupted' AND terminal.sequence = $3 LEFT JOIN LATERAL (SELECT COALESCE(m.client_message_id, m.id::text) AS prompt_id FROM messages m WHERE m.session_id = a.session_id AND m.canonical_turn_id = a.turn_id AND m.role = 'user' ORDER BY m.created_at ASC, m.id ASC LIMIT 1) prompt ON a.original_prompt_id IS NULL WHERE a.session_id = $1 AND a.turn_id = $2 AND a.admission_state = 'admitted' AND s.current_turn_id = a.turn_id AND COALESCE(a.original_prompt_id, prompt.prompt_id) = $4 AND NOT EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.continuation_of_turn_id = a.turn_id AND child.admission_state = 'admitted')`;
const READ_CONTINUATION_TARGET_FOR_COMMAND_SQL = `SELECT a.turn_id, a.harness_admission_receipt_json FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id JOIN canonical_lifecycle_events terminal ON terminal.turn_id = a.turn_id AND terminal.run_attempt_id = a.run_attempt_id AND terminal.event_type = 'turn.interrupted' AND terminal.sequence = $3 LEFT JOIN LATERAL (SELECT COALESCE(m.client_message_id, m.id::text) AS prompt_id FROM messages m WHERE m.session_id = a.session_id AND m.canonical_turn_id = a.turn_id AND m.role = 'user' ORDER BY m.created_at ASC, m.id ASC LIMIT 1) prompt ON a.original_prompt_id IS NULL WHERE a.session_id = $1 AND a.turn_id = $2 AND a.admission_state = 'admitted' AND COALESCE(a.original_prompt_id, prompt.prompt_id) = $4 AND ((s.current_turn_id = a.turn_id AND s.active_run_id IS NULL AND NOT EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.continuation_of_turn_id = a.turn_id AND child.admission_state = 'admitted')) OR EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.continuation_of_turn_id = a.turn_id AND child.client_message_id = $5 AND child.original_prompt_id = $4 AND child.continuation_terminal_sequence = $3 AND child.admission_state = 'admitted'))`;
const LOCK_THREAD_INPUT_STATE_SQL = `SELECT revision, paused FROM thread_input_state WHERE session_id = $1 AND thread_id = $2 AND workspace_id = $3 FOR UPDATE`;
const READ_THREAD_INPUT_REVISION_SQL = `SELECT revision FROM thread_input_state WHERE session_id = $1`;
const READ_CURRENT_COMPLETED_TURN_SQL = `SELECT 1 FROM sessions s JOIN LATERAL (SELECT event_type FROM canonical_lifecycle_events WHERE turn_id = s.current_turn_id ORDER BY sequence DESC LIMIT 1) terminal ON terminal.event_type = 'turn.completed' WHERE s.id = $1`;
const READ_QUEUED_START_SQL = `SELECT * FROM thread_inputs WHERE session_id = $1 AND user_id = $2 AND thread_id = $3 AND workspace_id = $4 AND id = $5`;
const READ_QUEUED_START_FOR_UPDATE_SQL = `${READ_QUEUED_START_SQL} FOR UPDATE`;
const CLAIM_QUEUED_START_SQL = `UPDATE thread_inputs SET state = 'consumed', receipt_json = $4::jsonb, version = version + 1, consumed_at = now(), updated_at = now() WHERE session_id = $1 AND id = $2 AND state = 'pending' AND delivery = 'queue' AND version = $3 RETURNING *`;
const CLEAR_THREAD_INPUT_PAUSE_SQL = `UPDATE thread_input_state SET paused = FALSE, pause_reason = NULL, revision = revision + 1, updated_at = now() WHERE session_id = $1 AND paused = TRUE`;
const READ_INTERRUPTED_TARGET_SQL = `SELECT a.*, s.user_id AS owner_user_id, root.prompt_id AS canonical_prompt_id, root.prompt_text, root.prompt_parts, root.source_run_id, terminal.event_json AS terminal_event_json, snapshot.event_json AS snapshot_event_json, artifact.event_json AS resume_artifact_event_json FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id JOIN canonical_lifecycle_events terminal ON terminal.turn_id = a.turn_id AND terminal.run_attempt_id = a.run_attempt_id AND terminal.event_type = 'turn.interrupted' AND terminal.sequence = $7 JOIN LATERAL (SELECT COALESCE(a.original_prompt_id, prompt.client_message_id, prompt.id::text) AS prompt_id, COALESCE(string_agg(part.content_json->>'text', '' ORDER BY part.session_sequence), '') AS prompt_text, COALESCE(json_agg(json_build_object('type', part.part_type, 'content', part.content_json) ORDER BY part.session_sequence) FILTER (WHERE part.id IS NOT NULL), '[]'::json) AS prompt_parts, root_admission.run_id AS source_run_id FROM messages prompt JOIN message_parts part ON part.message_id = prompt.id LEFT JOIN canonical_turn_admissions root_admission ON root_admission.turn_id = prompt.canonical_turn_id AND root_admission.session_id = prompt.session_id WHERE prompt.session_id = a.session_id AND prompt.role = 'user' AND ((a.original_prompt_id IS NOT NULL AND (prompt.id::text = a.original_prompt_id OR prompt.client_message_id = a.original_prompt_id)) OR (a.original_prompt_id IS NULL AND prompt.canonical_turn_id = a.turn_id)) GROUP BY prompt.id, root_admission.run_id ORDER BY prompt.created_at, prompt.id LIMIT 1) root ON TRUE LEFT JOIN LATERAL (SELECT e.event_json FROM canonical_lifecycle_events e WHERE e.turn_id = a.turn_id AND e.run_attempt_id = a.run_attempt_id AND e.event_type = 'workspace.snapshot_captured' AND e.sequence < terminal.sequence AND e.event_json->'payload'->'snapshot'->'snapshot'->>'phase' = 'terminal' AND e.event_json->'payload'->'snapshot'->'snapshot'->>'turnId' = a.turn_id AND e.event_json->'payload'->'snapshot'->'snapshot'->'resumeSnapshotRef'->>'artifactId' IS NOT NULL ORDER BY e.sequence DESC LIMIT 1) snapshot ON TRUE LEFT JOIN LATERAL (SELECT e.event_json FROM canonical_lifecycle_events e WHERE e.turn_id = a.turn_id AND e.run_attempt_id = a.run_attempt_id AND e.event_type = 'artifact.created' AND e.sequence < terminal.sequence AND e.event_json->'payload'->'artifact'->>'artifactId' = snapshot.event_json->'payload'->'snapshot'->'snapshot'->'resumeSnapshotRef'->>'artifactId' AND e.event_json->'payload'->'artifact'->'metadata'->>'role' = 'resume_workspace_progress' AND e.event_json->'payload'->'artifact'->'metadata'->>'sourceUserId' = $9 AND e.event_json->'payload'->'artifact'->'metadata'->>'sourceRunId' = a.run_id AND e.event_json->'payload'->'artifact'->'metadata'->>'sourceTurnId' = a.turn_id AND e.event_json->'payload'->'artifact'->'metadata'->>'sourceRunAttemptId' = a.run_attempt_id ORDER BY e.sequence DESC LIMIT 1) artifact ON TRUE WHERE (s.repository IS NULL OR (snapshot.event_json IS NOT NULL AND artifact.event_json IS NOT NULL)) AND a.session_id = $1 AND s.user_id = $2 AND s.workspace_id = $3 AND s.thread_id = $4 AND a.turn_id = $5 AND a.run_attempt_id = $6 AND a.admission_state = 'admitted' AND ((s.current_turn_id = a.turn_id AND NOT EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.continuation_of_turn_id = a.turn_id AND child.admission_state = 'admitted')) OR EXISTS (SELECT 1 FROM canonical_turn_admissions child WHERE child.session_id = a.session_id AND child.continuation_of_turn_id = a.turn_id AND child.client_message_id = $8 AND child.original_prompt_id = root.prompt_id AND child.continuation_terminal_sequence = $7 AND child.admission_state = 'admitted'))`;
const LOCK_ADMISSION_SQL = `SELECT a.*, s.user_id AS owner_user_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id WHERE a.session_id = $1 AND a.client_message_id = $2 FOR UPDATE OF a`;
const PROMOTE_ADMISSION_SQL = `UPDATE canonical_turn_admissions a SET admission_state = 'admitted', execution_state = 'pending', request_fingerprint = $3, admission_order = $4, native_provider_binding_json = $5::jsonb, admitted_at = now() WHERE a.session_id = $1 AND a.client_message_id = $2 AND a.admission_state = 'reserved' RETURNING a.*, (SELECT user_id FROM sessions WHERE id = a.session_id) AS owner_user_id`;
const ALLOCATE_ADMISSION_ORDER_SQL = `UPDATE sessions SET admission_sequence = admission_sequence + 1 WHERE id = $1 RETURNING admission_sequence AS admission_order`;
const READ_BY_TURN_SQL = `SELECT a.*, s.user_id AS owner_user_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id WHERE a.turn_id = $1`;
const READ_SESSION_RUN_SQL = `SELECT a.*, s.user_id AS owner_user_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id WHERE a.session_id = $1 AND a.run_id = $2 ORDER BY a.admission_order DESC NULLS LAST, a.created_at DESC LIMIT 1`;
const READ_PROMPT_BY_DEDUPE_SQL = `SELECT id AS prompt_message_id FROM messages WHERE session_id = $1 AND dedupe_key = $2`;
// Queue and resume can acquire before a reservation row exists. Use the same
// attempt key for those grants and for claims on the eventual admission.
async function lockStartup(tx: SqlClient, runAttemptId: string): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `turn-startup:${runAttemptId}`,
  ]);
}

const LOCK_ADMISSION_BY_TURN_SQL = `SELECT a.*, s.user_id AS owner_user_id FROM canonical_turn_admissions a JOIN sessions s ON s.id = a.session_id WHERE a.turn_id = $1 FOR UPDATE OF a`;
const LOCK_CLAIM_SESSION_SQL = `SELECT id FROM sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`;
const CLAIM_EXECUTION_SQL = `UPDATE canonical_turn_admissions SET execution_state = $3, execution_claim_id = $2, execution_claimed_at = now() WHERE turn_id = $1 AND admission_state = 'admitted' AND execution_state = 'pending' RETURNING *, (SELECT user_id FROM sessions WHERE id = canonical_turn_admissions.session_id) AS owner_user_id`;
const MARK_RECOVERY_REQUIRED_SQL = `UPDATE canonical_turn_admissions SET execution_state = 'recovery_required' WHERE turn_id = $1 AND execution_claim_id = $2 AND execution_state = 'running' RETURNING turn_id`;
const MARK_UNOWNED_STOP_RECOVERY_SQL = `UPDATE canonical_turn_admissions a SET execution_state = 'recovery_required' WHERE a.session_id = $2 AND a.workspace_id = $3 AND a.run_id = $4 AND a.thread_id = $5 AND a.turn_id = $6 AND a.run_attempt_id = $7 AND a.admission_state = 'admitted' AND a.execution_state IN ('pending', 'running', 'recovery_required') AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = a.session_id AND s.user_id = $1) RETURNING a.turn_id`;
const SET_CURRENT_SESSION_TURN_SQL = `UPDATE sessions SET current_turn_id = $3, updated_at = now() WHERE id = $1 AND active_run_id = $2`;
const BIND_PROMPT_TURN_IDENTITY_SQL = `UPDATE messages SET canonical_turn_id = $3, canonical_run_attempt_id = $4 WHERE session_id = $1 AND id = $2 AND role = 'user'`;
const ACTIVATE_CONTINUATION_SESSION_SQL = `UPDATE sessions SET active_run_id = $2, current_turn_id = $3, status = 'running', updated_at = now() WHERE id = $1 AND current_turn_id = $4 AND (active_run_id IS NULL OR active_run_id = $2) RETURNING id`;
const ACTIVATE_QUEUED_SESSION_SQL = `UPDATE sessions SET current_turn_id = $3, status = 'running', updated_at = now() WHERE id = $1 AND active_run_id = $2 RETURNING id`;
