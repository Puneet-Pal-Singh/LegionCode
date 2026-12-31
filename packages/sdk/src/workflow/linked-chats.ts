import { TurnBlockingStateSchema, runIdFromTurnId, type ActivityContext, type HostedSession, type LifecycleEvent, type Thread } from "@repo/platform-protocol";
import type { WorkflowDelegation } from "./delegations.js";
import type { ConversationScope } from "../platform/conversation-scope.js";

const labels = {
  idle: "Idle", unknown: "Status unavailable", queued: "Queued", working: "Working",
  waiting_for_approval: "Waiting for approval", waiting_for_user_input: "Waiting for input",
  retry_scheduled: "Retry scheduled", blocked: "Paused", stopping: "Stopping",
  stopped: "Stopped", interrupted: "Interrupted", completed: "Completed", failed: "Failed",
};
export type LinkedChatState = keyof typeof labels;
export type LinkedChatProvider = NonNullable<ActivityContext["harness"]> | "unknown";

type Dispatch = NonNullable<HostedSession["dispatch"]>;
export type LinkedChatBinding = {
  owner: string;
  workspaceId: string;
  id: string;
} & ({
  location: "Local";
  parentThreadId: string;
} | {
  location: "Cloud";
  threadId: string | null;
  dispatch: Pick<Dispatch, "source" | "turnId" | "attemptId" | "proposalId" | "worker" | "requestId" | "runId">;
});

export function linkedChatKey(binding: LinkedChatBinding) {
  const base = ["chat", binding.location, binding.owner, binding.workspaceId, binding.id];
  if (binding.location === "Local") return JSON.stringify([...base, binding.parentThreadId]);
  const d = binding.dispatch;
  return JSON.stringify([...base, binding.threadId, d.source.kind, d.source.id, d.turnId, d.attemptId,
    d.proposalId, d.worker, d.requestId, d.runId]);
}

export function linkedChatPresentation(state: LinkedChatState) {
  const activeRequest = state === "waiting_for_approval" ? "approval" as const :
    state === "waiting_for_user_input" ? "user_input" as const : undefined;
  // The existing delegation panel has only five groups. Keep the actual
  // source state separate from this coarse grouping.
  const status: WorkflowDelegation["status"] = state === "completed" || state === "failed" ? state :
    state === "stopped" || state === "interrupted" ? "interrupted" :
    state === "working" || state === "stopping" || state === "queued" || state === "retry_scheduled" ||
      activeRequest ? "working" : "unknown";
  return { phase: labels[state], activeRequest, status } as const;
}

export interface LinkedChat {
  readonly binding: LinkedChatBinding;
  readonly state: LinkedChatState;
  readonly provider: LinkedChatProvider;
  readonly runId?: string | null;
  readonly turnId?: string;
  readonly runAttemptId?: string;
}

type SourceChat<Location extends LinkedChatBinding["location"]> = LinkedChat & {
  binding: Extract<LinkedChatBinding, { location: Location }>;
};

export function localLinkedChat(thread: Thread): SourceChat<"Local"> | undefined {
  const { id, workspaceId, userId: owner, parentThreadId, activity, activeRunId } = thread;
  if (!parentThreadId || parentThreadId === id || thread.archivedAt || thread.status !== "active") return;
  const binding: LinkedChatBinding = { location: "Local", id, owner, workspaceId, parentThreadId };
  const state: LinkedChatState = activity && "outcome" in activity ? activity.outcome :
    activity && activity.blocking !== "none" ? activity.blocking : activeRunId || activity ? "working" : "idle";
  return { binding, state, provider: thread.activityContext?.harness ?? "unknown",
    runId: activeRunId, turnId: activity?.turnId };
}

export function savedCloudState(session: HostedSession): LinkedChatState {
  if (session.status === "completed" || session.status === "failed") return session.status;
  if (session.waitingForInputTurnId) return "waiting_for_user_input";
  switch (session.status) {
    case "waiting_for_approval": return "waiting_for_approval";
    case "running": return "working";
    case "idle": return "idle";
    case "paused": {
      const terminal = session.lastTerminalTurn;
      if (!session.activeRunId && terminal?.outcome === "stopped" &&
          terminal.turnId === session.lastTerminalTurnId && session.latestRunId) {
        try {
          if (runIdFromTurnId(terminal.turnId) === session.latestRunId) return "stopped";
        } catch { /* A legacy turn without a run cannot attest to this stop. */ }
      }
      return "blocked";
    }
  }
}

// Resolve only through the verified roster. The parent attempt identifies
// the launch. The child attempt identifies live evidence, never authority.
export function cloudLinkedChat(admitted: ReadonlyMap<string, HostedSession>, sessionId: string,
  evidence?: { state: LinkedChatState; scope: ConversationScope }): SourceChat<"Cloud"> | undefined {
  const session = admitted.get(sessionId);
  if (!session || session.id !== sessionId) return;
  const { dispatch, userId: owner, workspaceId, id, threadId } = session;
  if (!dispatch || dispatch.owner !== owner || !workspaceId || session.archivedAt) return;
  const { source, turnId, attemptId, proposalId, worker, requestId, runId } = dispatch;
  const binding: LinkedChatBinding = { location: "Cloud", id, owner, workspaceId, threadId,
    dispatch: { source, turnId, attemptId, proposalId, worker, requestId, runId } };
  const current = session.activeRunId ?? session.latestRunId;
  const scope = evidence?.scope;
  if (scope) {
    if (scope.workspaceId !== workspaceId || scope.sessionId !== id || scope.threadId !== threadId ||
        scope.runId !== current || !scope.runAttemptId || (session.latestRunId && session.latestRunId !== current)) return;
    try {
      if (runIdFromTurnId(scope.turnId) !== current) return;
    } catch { return; }
  }
  return { binding, state: evidence?.state ?? savedCloudState(session),
    provider: session.activityContext?.harness ?? "unknown",
    runId: current, turnId: scope?.turnId, runAttemptId: scope?.runAttemptId };
}

// Replay and live delivery use the same ordered events. Deltas cannot
// release a blocker, and an interrupted tool does not settle its turn.
export function advanceLinkedChat(state: LinkedChatState, event: LifecycleEvent): LinkedChatState {
  if (state === "completed" || state === "failed" || state === "interrupted" || state === "stopped") return state;
  switch (event.type) {
    case "turn.completed": return "completed";
    case "turn.failed": return "failed";
    case "turn.interrupted": return "interrupted";
    case "approval.requested": return "waiting_for_approval";
    case "user_input.requested": return "waiting_for_user_input";
    case "approval.decided": return state === "waiting_for_approval" ? "working" : state;
    case "user_input.responded": return state === "waiting_for_user_input" ? "working" : state;
    case "turn.blocking_changed": {
      const { kind } = TurnBlockingStateSchema.parse(event.payload.blockingState);
      return kind === "none" ? "working" : kind;
    }
    case "turn.queued":
    case "turn.started":
    case "run_attempt.started": return "queued";
    case "assistant_message.delta":
    case "reasoning.summary_delta":
    case "plan.updated":
    case "tool_call.started":
    case "tool_call.completed":
    case "tool_call.failed":
    case "tool_call.declined":
    case "tool_call.interrupted":
    case "tool_call.input_delta":
    case "tool_call.output_delta":
    case "command_execution.output_delta":
    case "file_change.patch_updated":
    case "delegation.observed":
    case "harness.activity_measured":
    case "context_compaction.started":
    case "context_compaction.completed": return state === "queued" || state === "unknown" ? "working" : state;
    default: return state;
  }
}
