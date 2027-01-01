import { endDelegations, observeDelegation, type WorkflowDelegation } from "./delegations.js";
import { githubMcpTarget, pullRequestTitle } from "./integration-output.js";
import { executablePresentation, gitCommandLabel } from "./command-presentation.js";
import { editExcerpt } from "./edit-excerpt.js";
import {
  ItemIdSchema,
  ContextBudgetSnapshotSchema,
  ResumeWorkspaceSnapshotRefSchema,
  TurnDiffPayloadSchema,
  UsageCostSnapshotSchema,
  WebSearchResultsSchema,
  type WebSearchResult,
  type UserInputRequest,
} from "@repo/platform-protocol";
import type {
  ApprovalId,
  ContextBudgetSnapshot,
  ItemId,
  LifecycleEvent,
  ObservedDelegation,
  Run,
  TurnDiffPayload,
  TurnId,
  UsageCostSnapshot,
} from "@repo/platform-protocol";
import {
  cancelPendingRequests,
  decideApproval,
  requestApproval,
  requestUserInput,
  respondToUserInput,
  resolveRequest,
} from "./workflow-request-projection.js";
import { updateItem, upsertItem } from "./workflow-item-operations.js";

// Keep both ends of the local worker’s 16 KiB excerpt, including trailing stderr.
const MAX_TOOL_OUTPUT_CONTENT_LENGTH = 16 * 1024;

export type WorkflowTerminalState = "completed" | "failed" | "interrupted";

export type WorkflowPhase =
  | "starting"
  | "working"
  | "waiting_for_approval"
  | "waiting_for_user_input"
  | "completed"
  | "failed"
  | "interrupted";

export type WorkflowItemStatus =
  | "active"
  | "completed"
  | "failed"
  | "declined"
  | "interrupted";

export type WorkflowItemKind =
  | "reasoning"
  | "commentary"
  | "plan"
  | "user_message"
  | "assistant_message"
  | "tool_call"
  | "command_execution"
  | "file_change"
  | "approval_request"
  | "user_input_request"
  | "context_compaction"
  | "warning"
  | "unknown";

export interface WorkflowItem {
  readonly itemId: ItemId;
  readonly sequence: number;
  readonly kind: WorkflowItemKind;
  readonly status: WorkflowItemStatus;
  readonly text: string;
  readonly detail: string | null;
  readonly toolFamily: string | null;
  readonly safeSummary: string | null;
  readonly inputSummary: string | null;
  readonly outputSummary: string | null;
  readonly toolName: string | null;
  readonly filePath: string | null;
  readonly command: string | null;
  readonly commandLabel?: string;
  readonly workingDirectory?: string;
  readonly commandStatus?: "running" | "stopping" | "stopped" | "exited";
  readonly exitCode?: number;
  readonly outputTruncated?: boolean;
  readonly staged?: boolean;
  readonly parentItemId?: ItemId;
  readonly toolCallId?: string;
  readonly toolArguments?: Readonly<Record<string, string | number>>;
  readonly integrationTarget?: string;
  readonly integrationTitle?: string;
  readonly outputContent: string | null;
  readonly webSearchResults?: readonly WebSearchResult[];
  readonly editExcerpt?: ReturnType<typeof editExcerpt>;
  readonly diffPreview: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly editChange?: "created" | "modified";
  readonly planSteps: readonly PlanWorkflowStep[];
  readonly compactionPhase: "compacting" | "compacted" | "failed" | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly request?: WorkflowRequest;
}

export interface WorkflowRequest {
  readonly launch?: Pick<LifecycleEvent, "threadId" | "turnId" | "runAttemptId"> & {
    readonly reviewRefs?: readonly string[];
  };
  readonly worker?: Pick<WorkflowDelegation, "delegationId" | "runAttemptId" | "childTurnId">;
  readonly form?: UserInputRequest;
  readonly requestId: string;
  /** Request boundaries can be narrower than the enclosing item's lifetime. */
  readonly requestedAt?: string;
  readonly settledAt?: string;
  readonly questions: readonly WorkflowRequestQuestion[];
  readonly answers: readonly WorkflowRequestAnswer[];
  readonly state:
    | "pending"
    | "approved"
    | "denied"
    | "cancelled"
    | "timed_out"
    | "answered"
    | "resolved";
}

export interface WorkflowRequestQuestion {
  readonly id: string;
  readonly question: string;
}

export interface WorkflowRequestAnswer {
  readonly questionId: string;
  readonly value: string;
}

export interface PlanWorkflowStep {
  readonly stepId: string;
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed";
}

export interface WorkflowApproval {
  readonly approvalId: ApprovalId;
  readonly itemId: ItemId;
  readonly question: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly options: readonly WorkflowApprovalOption[];
  readonly requestedAt: string;
  readonly decidedAt: string | null;
  readonly decision: string | null;
}

export interface WorkflowApprovalOption {
  readonly id: string;
  readonly label: string;
  readonly description: string | null;
}

export interface WorkflowTerminal {
  readonly state: WorkflowTerminalState;
  readonly eventId: string;
  readonly content: string;
  readonly errorCode?: string | null;
  readonly occurredAt: string;
}

export interface TurnWorkflowProjection {
  // Undefined until a lifecycle boundary is observed, null after settlement.
  readonly delegationAttemptId?: LifecycleEvent["runAttemptId"] | null;
  readonly nativeSubagentSpawnWorkerId?: string;
  // An owner's sends to its own nested workers live in the owner's
  // transcript, separate from the root's direct worker receipts.
  readonly nestedSends?: WorkflowDelegation["sentMessages"];
  readonly localWorkerActions?: readonly {
    readonly attempt: string;
    readonly worker: string;
    readonly turn: string;
    readonly action: NonNullable<ObservedDelegation["workerAction"]>;
  }[];
  readonly localAgentMessages?: readonly {
    readonly sequence: number;
    readonly target?: ObservedDelegation["messageTarget"];
    readonly attempt: string;
    readonly worker: string;
    readonly count: number;
    readonly turn: string;
    readonly at: string;
  }[];
  readonly delegations?: readonly WorkflowDelegation[];
  readonly turnId: TurnId;
  readonly revisionOfTurnId?: TurnId | null;
  readonly continuationOfTurnId?: TurnId | null;
  readonly originalPromptId?: string | null;
  readonly workspaceSnapshotState: "unknown" | "captured" | "unavailable";
  readonly resumeSnapshotAvailable: boolean | null;
  readonly executionCapability?: Run["executionCapability"];
  readonly workspaceSnapshotUnavailableReason: string | null;
  readonly resumeUnavailableReason: string | null;
  readonly lastSequence: number;
  readonly items: readonly WorkflowItem[];
  /** Transcript snapshots can still contain previews withdrawn by the kernel. */
  readonly replacedPreviewIds?: readonly ItemId[];
  readonly pendingApproval: WorkflowApproval | null;
  readonly terminal: WorkflowTerminal | null;
  readonly turnDiff: TurnDiffPayload | null;
  readonly activeThinking: boolean;
  readonly assistantText: string;
  readonly phase: WorkflowPhase;
  readonly startedAt: string | null;
  readonly settledAt: string | null;
  readonly contextBudget: ContextBudgetSnapshot | null;
  readonly usage: UsageCostSnapshot | null;
}

export function createTurnWorkflowProjection(
  turnId: TurnId,
): TurnWorkflowProjection {
  return {
    turnId,
    revisionOfTurnId: null,
    continuationOfTurnId: null,
    originalPromptId: null,
    workspaceSnapshotState: "unknown",
    resumeSnapshotAvailable: null,
    workspaceSnapshotUnavailableReason: null,
    resumeUnavailableReason: null,
    lastSequence: 0,
    items: [],
    pendingApproval: null,
    terminal: null,
    turnDiff: null,
    activeThinking: false,
    assistantText: "",
    phase: "starting",
    startedAt: null,
    settledAt: null,
    contextBudget: null,
    usage: null,
  };
}

// Text appended to the last item cannot change earlier answers, request
// state or reasoning activity. Keep that prefix only as long as its items.
interface WorkflowPrefix {
  readonly assistantText: string;
  readonly waitingForInput: boolean;
  readonly thinking: boolean;
}
const prefixes = new WeakMap<readonly WorkflowItem[], WorkflowPrefix>();

// An assistant answer ends a tool group but its text is rendered separately.
export function assistantActivityKey(items: readonly WorkflowItem[]): object | undefined {
  return items.at(-1)?.kind === "assistant_message" ? prefixes.get(items) : undefined;
}

function workflowPrefix(
  projection: TurnWorkflowProjection,
  next: TurnWorkflowProjection,
  event: LifecycleEvent,
): WorkflowPrefix {
  const cached = prefixes.get(next.items);
  if (cached) return cached;
  const last = next.items.at(-1);
  if (last && (event.type === "assistant_message.delta" || event.type === "reasoning.summary_delta") &&
      readItemId(event) === last.itemId) {
    const previous = prefixes.get(projection.items);
    if (previous) {
      prefixes.set(next.items, previous);
      return previous;
    }
  }
  let assistantText = "";
  let waitingForInput = false;
  let thinking = false;
  for (const item of next.items) {
    if (item.status === "active") {
      if (item.kind === "reasoning" || item.kind === "plan") thinking = true;
      if (item.kind === "user_input_request" && item.request?.state === "pending") waitingForInput = true;
    }
    if (item !== last && item.kind === "assistant_message") {
      const text = item.text.trim();
      if (text) assistantText += (assistantText ? "\n\n" : "") + text;
    }
  }
  const prefix = { assistantText, waitingForInput, thinking };
  prefixes.set(next.items, prefix);
  return prefix;
}

export function applyLifecycleEvent(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  if (event.turnId !== projection.turnId) {
    return projection;
  }
  const next = applyKnownEvent(projection, event);
  const { assistantText: prefix, waitingForInput, thinking } = workflowPrefix(projection, next, event);
  let assistantText = projection.assistantText;
  if (next.items !== projection.items) {
    const last = next.items.at(-1);
    const text = last?.kind === "assistant_message" ? last.text.trim() : "";
    assistantText = prefix && text ? prefix + "\n\n" + text : prefix || text;
  }
  return {
    ...next,
    lastSequence: Math.max(next.lastSequence, event.sequence),
    phase: next.terminal ? next.phase : next.pendingApproval ? "waiting_for_approval"
      : waitingForInput ? "waiting_for_user_input" : next.phase,
    activeThinking: !next.terminal && thinking,
    assistantText,
  };
}

export function replayTurnWorkflowProjection(
  turnId: TurnId,
  events: readonly LifecycleEvent[],
): TurnWorkflowProjection {
  return events.reduce(
    applyLifecycleEvent,
    createTurnWorkflowProjection(turnId),
  );
}

function closeWorkerActions(actions: TurnWorkflowProjection["localWorkerActions"], attempt?: string) {
  return actions?.map(receipt => receipt.action.state === "running" && (!attempt || receipt.attempt === attempt)
    ? { ...receipt, action: { ...receipt.action, state: "interrupted" as const } } : receipt);
}

function applyKnownEvent(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const type = event.type;
  switch (type) {
    case "turn.started":
      return {
        ...projection,
        revisionOfTurnId: event.payload.revisionOfTurnId ?? null,
        continuationOfTurnId: event.payload.continuationOfTurnId ?? null,
        originalPromptId: event.payload.originalPromptId ?? null,
        phase: "starting",
        startedAt: earlierTimestamp(projection.startedAt, event.createdAt),
      };
    case "workspace.snapshot_captured": {
      const payload = readPayload(event);
      const bundle = readRecord(payload.snapshot);
      const snapshot = readRecord(bundle?.snapshot);
      if (!snapshot || readString(snapshot, "phase") !== "terminal") {
        return projection;
      }
      const resumeSnapshotRef = ResumeWorkspaceSnapshotRefSchema.safeParse(
        snapshot.resumeSnapshotRef,
      );
      const resumeUnavailableReason = readString(
        snapshot,
        "resumeUnavailableReason",
      );
      return {
        ...projection,
        workspaceSnapshotState: "captured",
        resumeSnapshotAvailable: resumeSnapshotRef.success,
        workspaceSnapshotUnavailableReason: null,
        resumeUnavailableReason: resumeSnapshotRef.success
          ? null
          : (resumeUnavailableReason ?? "snapshot_unavailable"),
      };
    }
    case "workspace.snapshot_unavailable": {
      const reason = readString(readPayload(event), "reason");
      return {
        ...projection,
        workspaceSnapshotState: "unavailable",
        resumeSnapshotAvailable: false,
        workspaceSnapshotUnavailableReason: reason ?? "snapshot_unavailable",
        resumeUnavailableReason: reason ?? "snapshot_unavailable",
      };
    }
    case "delegation.observed":
      if (projection.terminal || event.sequence <= projection.lastSequence ||
          (projection.delegationAttemptId !== undefined && projection.delegationAttemptId !== event.runAttemptId))
        return projection;
      // A delivery receipt cannot create a second directory entry. Only the
      // authorized local graph may attach it to an admitted generation.
      if (event.payload.workerAction && !event.payload.cloudTask) {
        if (event.producer.kind !== "runtime_kernel" || event.producer.id !== projection.nativeSubagentSpawnWorkerId ||
            !event.payload.childTurnId) return projection;
        const action = event.payload.workerAction;
        const receipt = { attempt: event.runAttemptId, worker: event.payload.delegationId,
          turn: event.payload.childTurnId, action };
        const history = projection.localWorkerActions ?? [];
        const previous = history.find(item => item.action.id === action.id && item.attempt === receipt.attempt);
        if (previous && (previous.turn !== receipt.turn || previous.worker !== receipt.worker ||
            previous.action.tool !== action.tool || previous.action.state !== "running")) return projection;
        return { ...projection, localWorkerActions: previous
          ? history.map(item => item === previous ? receipt : item) : [...history, receipt].slice(-64) };
      }
      if ((event.payload.messagesApplied || event.payload.messageTarget) && !event.payload.cloudTask) {
        const { childTurnId, delegationId, messageTarget } = event.payload;
        if (event.producer.kind === "runtime_kernel" && childTurnId === event.turnId &&
            messageTarget && projection.delegationAttemptId === event.runAttemptId) {
          const recipient = projection.delegations?.find(report => report.provider === "native" &&
            report.runAttemptId === event.runAttemptId && report.parentDelegationId === delegationId &&
            report.delegationId === messageTarget && report.cloudTask && !report.attemptEnded);
          if (!recipient) return projection;
          return { ...projection, nestedSends: [...(projection.nestedSends ?? []), {
            id: String(event.sequence), createdAt: event.createdAt, childTurnId,
            target: messageTarget, name: recipient.title,
          }].slice(-64) };
        }
        if (event.producer.kind !== "runtime_kernel" || event.producer.id !== projection.nativeSubagentSpawnWorkerId ||
            !event.payload.childTurnId) return projection;
        const receipt = { attempt: event.runAttemptId, worker: event.payload.delegationId,
          turn: event.payload.childTurnId, count: event.payload.messagesApplied ?? 1, at: event.createdAt,
          sequence: event.sequence, target: event.payload.messageTarget };
        return { ...projection, localAgentMessages: [...(projection.localAgentMessages ?? []), receipt].slice(-64) };
      }
      return {
        ...projection, delegations: observeDelegation(projection.delegations, event),
      };
    case "run_attempt.succeeded":
    case "run_attempt.interrupted":
    case "run_attempt.failed":
      if (event.sequence <= projection.lastSequence) return projection;
      return { ...projection,
        delegationAttemptId: projection.delegationAttemptId && projection.delegationAttemptId !== event.runAttemptId
          ? projection.delegationAttemptId : null,
        delegations: endDelegations(projection.delegations, event, true),
        localWorkerActions: closeWorkerActions(projection.localWorkerActions, event.runAttemptId) };
    case "run_attempt.started":
      if (projection.terminal || event.sequence <= projection.lastSequence) return projection;
      return {
        ...projection,
        delegationAttemptId: event.runAttemptId,
        nestedSends: undefined,
        nativeSubagentSpawnWorkerId: undefined,
        executionCapability: event.payload.executionCapability ?? "repository",
        phase: "working",
        startedAt: earlierTimestamp(projection.startedAt, event.createdAt),
      };
    case "item.started":
      return {
        ...upsertItem(projection, createStartedItem(event)),
        phase: "working",
      };
    case "assistant_message.delta":
      return {
        // A delta may consist entirely of a word separator or Markdown indentation.
        ...appendItemText(projection, requireItemId(event), event.payload.delta ?? readTextPayload(event.payload)),
        phase: "working",
      };
    case "reasoning.summary_delta":
      return {
        ...appendReasoningText(projection, event),
        phase: "working",
      };
    case "plan.updated":
      return { ...updatePlanItem(projection, event), phase: "working" };
    case "item.updated":
      return { ...updateItemFromPayload(projection, event), phase: "working" };
    case "item.completed":
    case "item.failed":
    case "item.declined":
    case "item.interrupted":
      return { ...settleItem(projection, event, type), phase: "working" };
    case "tool_call.started":
    case "tool_call.input_delta":
    case "tool_call.output_delta":
    case "tool_call.completed":
    case "tool_call.failed":
    case "tool_call.declined":
    case "tool_call.interrupted":
      return {
        ...handleToolCallEvent(projection, event, type),
        ...(event.producer.kind === "runtime_kernel" && event.payload.toolName === "subagent_spawn"
          ? { nativeSubagentSpawnWorkerId: event.producer.id } : {}),
        phase: "working",
      };
    case "approval.requested":
      return requestApproval(projection, event);
    case "approval.decided":
      return decideApproval(projection, event);
    case "user_input.requested":
      return requestUserInput(projection, event);
    case "user_input.responded":
      return respondToUserInput(projection, event);
    case "request.resolved":
      return resolveRequest(projection, event);
    case "turn.diff_updated":
      return {
        ...projection,
        turnDiff: readTurnDiff(readPayload(event)),
        phase: "working",
      };
    case "context_budget.updated":
      return {
        ...projection,
        contextBudget: readContextBudget(readPayload(event)),
      };
    case "usage.updated":
      return {
        ...projection,
        usage: readUsage(readPayload(event)),
      };
    case "context_compaction.requested":
    case "context_compaction.started":
    case "context_compaction.completed":
    case "context_compaction.failed":
      return {
        ...upsertCompactionItem(projection, event),
        phase:
          event.type === "context_compaction.failed" ? "failed" : "working",
      };
    case "turn.completed":
      return settleTurn(projection, "completed", event);
    case "turn.failed":
      return settleTurn(projection, "failed", event);
    case "turn.interrupted":
      return settleTurn(projection, "interrupted", event);
    default:
      return projection;
  }
}

function readItemId(event: LifecycleEvent): ItemId | null {
  return "itemId" in event ? (event.itemId ?? null) : null;
}

function readPayload(event: LifecycleEvent): Record<string, unknown> {
  return event.payload;
}

function readItemKind(payload: Record<string, unknown>): WorkflowItemKind {
  const value = readString(payload, "kind");
  switch (value) {
    case "reasoning":
    case "commentary":
    case "assistant_message":
    case "plan":
    case "tool_call":
    case "command_execution":
    case "file_change":
    case "approval_request":
    case "user_input_request":
    case "context_compaction":
    case "warning":
      return value;
    case "user_message":
      return "user_message";
    default:
      return "unknown";
  }
}

function createStartedItem(event: LifecycleEvent): WorkflowItem {
  const payload = readPayload(event);
  return {
    itemId: requireItemId(event),
    sequence: event.sequence,
    kind: readItemKind(payload),
    ...(payload.kind === "approval_request"
      ? { parentItemId: ItemIdSchema.safeParse(payload.parentItemId).data } : {}),
    status: "active",
    text: readTextPayload(payload),
    detail: readDisplayDetail(payload),
    toolFamily: readToolFamily(payload),
    safeSummary:
      readString(payload, "safeSummary") ?? readDisplayTitle(payload),
    inputSummary:
      readString(payload, "inputSummary") ?? readDisplayInput(payload),
    outputSummary:
      readString(payload, "outputSummary") ?? readDisplayOutput(payload),
    ...readToolDetails(payload),
    planSteps: readPlanSteps(payload),
    compactionPhase: readCompactionPhase(payload),
    startedAt: event.createdAt,
    completedAt: null,
  };
}

function appendItemText(
  projection: TurnWorkflowProjection,
  itemId: ItemId,
  text: string,
): TurnWorkflowProjection {
  if (!text) return projection;
  return updateItem(projection, itemId, (item) => ({
    ...item,
    text: item.text ? `${item.text}${text}` : text,
  }));
}

function appendReasoningText(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  if (payload.displaySafe !== true) return projection;
  const delta = readTextPayload(payload);
  if (!delta) return projection;
  return updateItem(projection, requireItemId(event), item => ({
    ...item,
    text: item.text + delta,
    safeSummary: (item.safeSummary ?? "") + delta,
  }));
}

function updatePlanItem(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  return updateItem(projection, requireItemId(event), (item) => ({
    ...item,
    detail: readString(payload, "explanation") ?? item.detail,
    planSteps: readPlanSteps(payload),
  }));
}

function updateItemFromPayload(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  return updateItem(projection, requireItemId(event), (item) => ({
    ...item,
    text: readTextPayload(payload) || item.text,
    detail: readDisplayDetail(payload) ?? item.detail,
    inputSummary: readString(payload, "inputSummary") ?? item.inputSummary,
    outputSummary: readString(payload, "outputSummary") ?? item.outputSummary,
    ...mergeToolDetails(item, readToolDetails(payload, item.toolName)),
    compactionPhase: readCompactionPhase(payload) ?? item.compactionPhase,
    planSteps: readPlanSteps(payload).length
      ? readPlanSteps(payload)
      : item.planSteps,
  }));
}

function settleItem(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
  eventType: string,
): TurnWorkflowProjection {
  const status = eventType.replace("item.", "") as WorkflowItemStatus;
  const payload = readPayload(event);
  const resultText =
    eventType === "item.completed" ? readTextPayload(payload) : "";
  const itemId = readItemId(event);
  if (!itemId) return projection;
  // Apply the same replacement during live delivery and historical replay.
  if (event.type === "item.completed" && event.producer.kind === "runtime_kernel" &&
      event.payload.result.previewReplaced === true) {
    const items = projection.items.filter(item => item.itemId !== itemId || item.kind !== "commentary");
    if (items.length === projection.items.length) return projection;
    return {
      ...projection,
      items,
      replacedPreviewIds: [...(projection.replacedPreviewIds ?? []), itemId],
    };
  }
  return updateItem(projection, itemId, (item) => ({
    ...item,
    status,
    text: resultText || item.text,
    completedAt: event.createdAt,
  }));
}

function handleToolCallEvent(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
  eventType: string,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  const itemId = readItemId(event);
  if (!itemId) return projection;
  if (eventType === "tool_call.started") {
    return {
      ...upsertItem(projection, {
        itemId,
        sequence: event.sequence,
        kind: "tool_call",
        toolCallId: event.type === "tool_call.started" ? event.toolCallId : undefined,
        status: "active",
        text: readTextPayload(payload),
        detail: readDisplayDetail(payload),
        toolFamily: readToolFamily(payload),
        safeSummary: readDisplayTitle(payload),
        inputSummary: readDisplayInput(payload),
        outputSummary: readDisplayOutput(payload),
        ...readToolDetails(payload),
        ...(payload.toolName === "subagent_spawn" || payload.toolName === "subagent_wait"
          ? { toolName: payload.toolName } : {}),
        planSteps: [],
        compactionPhase: null,
        startedAt: event.createdAt,
        completedAt: null,
      }),
      phase: "working",
    };
  }
  if (eventType === "tool_call.input_delta") {
    return updateItem(projection, itemId, (item) => ({
      ...item,
      inputSummary: appendBounded(item.inputSummary, readTextPayload(payload)),
      editExcerpt: item.toolName === "edit_file" ? editExcerpt(readRecord(payload.input) ?? {}) : undefined,
      ...mergeToolDetails(item, readToolDetails(payload, item.toolName)),
    }));
  }
  if (eventType === "tool_call.output_delta") {
    return updateItem(projection, itemId, (item) => {
      if (item.toolFamily === "shell" && typeof payload.output === "string") {
        return {
          ...item,
          outputTruncated: item.outputTruncated ||
            (item.outputContent?.length ?? 0) + payload.output.length > MAX_TOOL_OUTPUT_CONTENT_LENGTH,
          outputContent: boundedCommandOutput((item.outputContent ?? "") + payload.output),
        };
      }
      return {
        ...item,
        outputSummary: appendBounded(
          item.outputSummary,
          readTextPayload(payload),
        ),
      };
    });
  }
  const statusMap: Record<string, WorkflowItemStatus> = {
    "tool_call.completed": "completed",
    "tool_call.failed": "failed",
    "tool_call.declined": "declined",
    "tool_call.interrupted": "interrupted",
  };
  const status = statusMap[eventType] ?? "completed";
  const resultText =
    eventType === "tool_call.completed" ? readTextPayload(payload) : "";
  return updateItem(projection, itemId, (item) => ({
    ...item,
    status,
    text: resultText || item.text,
    ...mergeToolDetails(item, readToolDetails(payload, item.toolName)),
    ...(status === "failed" ? {
      outputSummary: readBoundedString(readRecord(payload.failure)?.message, 500) ?? item.outputSummary,
    } : {}),
    ...(item.toolFamily === "web" && item.toolName === "web_search"
      ? projectWebSearch(payload, status)
      : {}),
    completedAt: event.createdAt,
  }));
}

function projectWebSearch(
  payload: Record<string, unknown>,
  status: WorkflowItemStatus,
) {
  if (status === "failed") {
    const failure = readRecord(payload.failure);
    return { outputSummary: readBoundedString(failure?.message, 280) };
  }
  if (status !== "completed") return {};
  const result = readRecord(payload.result);
  const metadata = readRecord(result?.metadata);
  const sources = WebSearchResultsSchema.safeParse(metadata?.webSearchResults);
  if (!sources.success) return { outputSummary: "Search results unavailable" };
  return { webSearchResults: sources.data };
}

function settleTurn(
  projection: TurnWorkflowProjection,
  state: WorkflowTerminalState,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  const outcome =
    (payload.outcome as Record<string, unknown> | undefined) ?? {};
  const failure = readRecord(outcome.failure);
  const settledItems = cancelPendingRequests(projection.items, event);
  return {
    ...projection,
    items: settledItems,
    delegations: endDelegations(projection.delegations, event),
    localWorkerActions: closeWorkerActions(projection.localWorkerActions),
    pendingApproval: null,
    terminal: {
      state,
      eventId: event.eventId,
      content:
        readString(outcome, "summary") ??
        (failure ? readString(failure, "message") : null) ??
        state,
      errorCode:
        readString(outcome, "code") ??
        (failure ? readString(failure, "code") : null),
      occurredAt: event.createdAt,
    },
    phase: state,
    settledAt: event.createdAt,
  };
}

function readTurnDiff(
  payload: Record<string, unknown>,
): TurnDiffPayload | null {
  const candidate = payload.diff ?? payload;
  const parsed = TurnDiffPayloadSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function readContextBudget(
  payload: Record<string, unknown>,
): ContextBudgetSnapshot | null {
  const parsed = ContextBudgetSnapshotSchema.safeParse(payload.snapshot);
  return parsed.success ? parsed.data : null;
}

function readUsage(payload: Record<string, unknown>): UsageCostSnapshot | null {
  const parsed = UsageCostSnapshotSchema.safeParse(payload.usage);
  return parsed.success ? parsed.data : null;
}

function readTextPayload(payload: Record<string, unknown>): string {
  return (
    readString(payload, "delta") ??
    readString(payload, "text") ??
    readString(payload, "content") ??
    readString(payload, "summary") ??
    ""
  );
}

function readBoundedString(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, maxLength)
    : null;
}

function readToolFamily(payload: Record<string, unknown>): string | null {
  const display = readRecord(payload.display);
  return (
    readBoundedString(payload.toolFamily, 80) ??
    readBoundedString(display?.family, 80) ??
    (payload.kind === "command_execution" ? "shell" : null)
  );
}

function readDisplayInput(payload: Record<string, unknown>): string | null {
  const display = readRecord(payload.display);
  return (
    readBoundedString(payload.inputSummary, 280) ??
    readBoundedString(display?.inputSummary, 280)
  );
}

function readDisplayTitle(payload: Record<string, unknown>): string | null {
  const display = readRecord(payload.display);
  return readBoundedString(display?.title, 160);
}

function readDisplayOutput(payload: Record<string, unknown>): string | null {
  const display = readRecord(payload.display);
  return (
    readBoundedString(payload.outputSummary, 280) ??
    readBoundedString(display?.outputSummary, 280)
  );
}

function readCompactionPhase(
  payload: Record<string, unknown>,
): "compacting" | "compacted" | "failed" | null {
  const value = payload.compactionPhase ?? payload.phase;
  return value === "compacting" || value === "compacted" || value === "failed"
    ? value
    : null;
}

function upsertCompactionItem(
  projection: TurnWorkflowProjection,
  event: LifecycleEvent,
): TurnWorkflowProjection {
  const payload = readPayload(event);
  const itemId = requireItemId(event);
  const phase = readCompactionPhase(payload);
  const existing = projection.items.find((item) => item.itemId === itemId);
  return upsertItem(projection, {
    itemId,
    sequence: existing?.sequence ?? event.sequence,
    kind: "context_compaction",
    status:
      event.type === "context_compaction.completed"
        ? "completed"
        : event.type === "context_compaction.failed"
          ? "failed"
          : "active",
    text:
      event.type === "context_compaction.failed"
        ? (readString(payload, "error") ?? "Context compaction failed")
        : event.type === "context_compaction.completed"
          ? payload.mode === "automatic" ? "Context automatically compacted" : "Context compacted"
          : "Compacting context",
    detail: null,
    toolFamily: null,
    safeSummary: null,
    inputSummary: null,
    outputSummary: null,
    toolName: null,
    filePath: null,
    command: null,
    outputContent: null,
    diffPreview: null,
    additions: null,
    deletions: null,
    planSteps: [],
    compactionPhase: phase,
    startedAt: existing?.startedAt ?? event.createdAt,
    completedAt:
      event.type === "context_compaction.completed" ||
      event.type === "context_compaction.failed"
        ? event.createdAt
        : null,
  });
}

type WorkflowToolDetails = Pick<
  WorkflowItem,
  | "toolName"
  | "filePath"
  | "command"
  | "commandLabel"
  | "workingDirectory"
  | "commandStatus"
  | "exitCode"
  | "outputTruncated"
  | "staged"
  | "toolArguments"
  | "integrationTarget"
  | "integrationTitle"
  | "outputContent"
  | "diffPreview"
  | "additions"
  | "deletions"
  | "editChange"
>;

// Apply the same limit to streaming, terminal and replayed command results.
// Keep a fixed prefix on each append so repeated truncation leaves one gap.
function boundedCommandOutput(text: string): string {
  if (text.length <= MAX_TOOL_OUTPUT_CONTENT_LENGTH) return text;
  const gap = "\n[… output omitted …]\n";
  const prefix = MAX_TOOL_OUTPUT_CONTENT_LENGTH / 2;
  const head = text.slice(0, prefix).replace(/[\uD800-\uDBFF]$/u, " ");
  const tail = text.slice(-(MAX_TOOL_OUTPUT_CONTENT_LENGTH - prefix - gap.length))
    .replace(/^[\uDC00-\uDFFF]/u, "");
  return head + gap + tail;
}

function readToolDetails(
  payload: Record<string, unknown>,
  name?: string | null,
): WorkflowToolDetails {
  const display = readRecord(payload.display);
  const input = readRecord(payload.input);
  const result = readRecord(payload.result);
  const metadata = readRecord(result?.metadata);
  const command = metadata ?? readRecord(readRecord(payload.failure)?.details);
  const activity = readRecord(metadata?.activity) ?? metadata;
  const toolName = name ?? readBoundedString(payload.toolName, 160) ?? readBoundedString(display?.namespace, 160);
  // A complete MCP result can include both text blocks and structured content.
  const contentLimit = toolName === "mcp_call" ? 32_000 : MAX_TOOL_OUTPUT_CONTENT_LENGTH;
  const commandStatus = typeof metadata?.sessionId === "string" ? metadata.status : undefined;
  const shellOutput = toolName === "run_executable" || toolName === "bash" || toolName === "shell_session"
    ? (typeof result?.content === "string" && result.content) ||
      (typeof result?.output === "string" && result.output) || undefined
    : undefined;
  const repo = (toolName?.startsWith("github_") || toolName === "git_create_pull_request") && typeof input?.owner === "string" && typeof input.repo === "string"
    ? [input.owner, input.repo].filter(part => /^[a-z0-9_.-]{1,100}$/iu.test(part)) : [];
  const issue = input?.issueNumber ?? input?.pullNumber ?? input?.number;
  const actionsId = input?.actionsRunId ?? input?.actionsJobId;
  const reference = Number.isSafeInteger(issue) ? "#" + String(issue)
    : Number.isSafeInteger(actionsId) ? " · " + String(actionsId) : "";
  return {
    toolName,
    // Never project arbitrary arguments, PR bodies or credential-bearing transport data.
    toolArguments: repo.length === 2 && input ? {
      owner: String(input.owner), repo: String(input.repo),
      ...(Number.isSafeInteger(issue) ? { number: Number(issue) } : {}),
      ...(Number.isSafeInteger(actionsId) ? { actionsId: Number(actionsId) } : {}),
      ...(typeof input.expectedHeadSha === "string" && /^[a-f0-9]{40}$/i.test(input.expectedHeadSha)
        ? { expectedHeadSha: input.expectedHeadSha } : {}),
      ...(input.mergeMethod === "merge" || input.mergeMethod === "rebase" || input.mergeMethod === "squash"
        ? { mergeMethod: input.mergeMethod } : {}),
      ...(input.state === "open" || input.state === "closed" ? { state: input.state } : {}),
    } : undefined,
    integrationTitle: toolName === "git_create_pull_request" ? pullRequestTitle(input?.title) : undefined,
    integrationTarget: repo.length === 2 ? repo.join("/") + reference : undefined,
    ...(toolName === "mcp_call" ? githubMcpTarget(input) : {}),
    staged: toolName === "git_diff" && typeof input?.staged === "boolean" ? input.staged : undefined,
    filePath:
      readBoundedString(input?.path, 500) ??
      readBoundedString(activity?.filePath, 500),
    command: readBoundedString(input?.command, 4_000),
    ...(input && toolName?.startsWith("git_") ? { commandLabel: gitCommandLabel(toolName, input) } : {}),
    ...(toolName === "run_executable" ? executablePresentation(input, readDisplayInput(payload)) : {}),
    commandStatus: commandStatus === "running" || commandStatus === "stopping" ||
      commandStatus === "stopped" || commandStatus === "exited" ? commandStatus : undefined,
    exitCode: typeof command?.exitCode === "number" && Number.isSafeInteger(command.exitCode) ? command.exitCode : undefined,
    outputTruncated: command?.truncated === true ||
      (shellOutput?.length ?? 0) > MAX_TOOL_OUTPUT_CONTENT_LENGTH ||
      (typeof result?.content === "string" && (result.content.length > contentLimit ||
        (toolName === "mcp_call" && result.content.endsWith("\n[truncated]")))),
    outputContent: shellOutput ? boundedCommandOutput(shellOutput)
      : typeof result?.content === "string" && result.content.length > 0
      ? result.content.slice(0, contentLimit)
      : readBoundedString(result?.output, MAX_TOOL_OUTPUT_CONTENT_LENGTH),
    diffPreview: readBoundedString(activity?.diffPreview, 16_000),
    additions: readFiniteNumber(activity?.additions),
    deletions: readFiniteNumber(activity?.deletions),
    editChange: readEditChange(activity?.change),
  };
}

function mergeToolDetails(
  current: WorkflowToolDetails,
  next: WorkflowToolDetails,
): WorkflowToolDetails {
  return {
    toolName: next.toolName ?? current.toolName,
    filePath: next.filePath ?? current.filePath,
    command: next.command ?? current.command,
    commandLabel: next.commandLabel ?? current.commandLabel,
    workingDirectory: next.workingDirectory ?? current.workingDirectory,
    commandStatus: next.commandStatus ?? current.commandStatus,
    exitCode: next.exitCode ?? current.exitCode,
    outputTruncated: next.outputTruncated || current.outputTruncated,
    staged: next.staged ?? current.staged,
    toolArguments: next.toolArguments ?? current.toolArguments,
    integrationTitle: next.integrationTitle ?? current.integrationTitle,
    integrationTarget: next.integrationTarget ?? current.integrationTarget,
    outputContent: next.outputContent ?? current.outputContent,
    diffPreview: next.diffPreview ?? current.diffPreview,
    additions: next.additions ?? current.additions,
    deletions: next.deletions ?? current.deletions,
    editChange: next.editChange ?? current.editChange,
  };
}

function readEditChange(value: unknown): "created" | "modified" | undefined {
  return value === "created" || value === "modified" ? value : undefined;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readPlanSteps(
  payload: Record<string, unknown>,
): readonly PlanWorkflowStep[] {
  const steps = payload.steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    const record = readRecord(step);
    const stepId = record ? readString(record, "stepId") : null;
    const title = record ? readString(record, "title") : null;
    const status = record?.status;
    if (
      !stepId ||
      !title ||
      !["pending", "in_progress", "completed"].includes(String(status))
    ) {
      return [];
    }
    return [{ stepId, title, status: status as PlanWorkflowStep["status"] }];
  });
}

function appendBounded(
  current: string | null,
  next: string,
  maxLength = 4_000,
): string | null {
  if (!next) return current;
  return `${current ?? ""}${next}`.slice(0, maxLength);
}

function readDisplayDetail(payload: Record<string, unknown>): string | null {
  const display = readRecord(payload.display);
  return (
    readBoundedString(payload.detail, 280) ??
    readBoundedString(display?.inputSummary, 280) ??
    readBoundedString(display?.outputSummary, 280)
  );
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requireItemId(event: LifecycleEvent): ItemId {
  const itemId = readItemId(event);
  if (!itemId) {
    throw new Error(`Lifecycle event ${event.type} is missing itemId.`);
  }
  return itemId;
}

function readString(
  payload: Record<string, unknown>,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function earlierTimestamp(current: string | null, candidate: string): string {
  if (!current) return candidate;
  return Date.parse(candidate) < Date.parse(current) ? candidate : current;
}

export function workflowPhaseLabel(
  phase: WorkflowPhase,
  items: readonly WorkflowItem[] = [],
): string {
  switch (phase) {
    case "starting":
      return "Starting";
    case "working":
      return "Working";
    case "waiting_for_approval":
      return "Waiting for approval";
    case "waiting_for_user_input": {
      const pending = items.filter(item => item.request?.state === "pending");
      return pending.length && pending.every(item => item.request?.form?.chatExchange)
        ? "Waiting for chat"
        : "Waiting for your input";
    }
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "interrupted":
      return "Interrupted";
  }
}
