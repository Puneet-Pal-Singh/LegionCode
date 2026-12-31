import { runIdFromTurnId, type ActivityContext, type HostedSession, type Thread } from "@repo/platform-protocol";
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
  const status = state === "completed" || state === "failed" ? state :
    state === "stopped" || state === "interrupted" ? "interrupted" :
    state === "working" || state === "stopping" || state === "queued" || state === "retry_scheduled" ||
      activeRequest ? "working" : "unknown";
  return { phase: labels[state], activeRequest, status } as const;
}

export function localLinkedChat(thread: Thread) {
  const { id, workspaceId, userId: owner, parentThreadId, activity, activeRunId } = thread;
  if (!parentThreadId || parentThreadId === id || thread.archivedAt || thread.status !== "active") return;
  const binding: LinkedChatBinding = { location: "Local", id, owner, workspaceId, parentThreadId };
  const state: LinkedChatState = activity && "outcome" in activity ? activity.outcome :
    activity && activity.blocking !== "none" ? activity.blocking : activeRunId || activity ? "working" : "idle";
  return { binding, state, provider: thread.activityContext?.harness ?? "unknown" as const,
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

// Only call for a roster admission. A dispatch reservation alone is not proof.
// The parent attempt identifies the launch. The child attempt identifies live evidence.
export function cloudLinkedChat(session: HostedSession, evidence?: { state: LinkedChatState; scope: ConversationScope }) {
  const { dispatch, userId: owner, workspaceId, id, threadId } = session;
  if (!dispatch || dispatch.owner !== owner || !workspaceId || session.archivedAt) return;
  const { source, turnId, attemptId, proposalId, worker, requestId, runId } = dispatch;
  const binding: LinkedChatBinding = { location: "Cloud", id, owner, workspaceId, threadId,
    dispatch: { source, turnId, attemptId, proposalId, worker, requestId, runId } };
  const current = session.activeRunId ?? session.latestRunId;
  const scope = evidence?.scope;
  if (scope && (scope.workspaceId !== workspaceId || scope.sessionId !== id || scope.threadId !== threadId ||
      scope.runId !== current || !scope.turnId || !scope.runAttemptId)) return;
  return { binding, state: evidence?.state ?? savedCloudState(session),
    provider: session.activityContext?.harness ?? "unknown" as const,
    runId: current, turnId: scope?.turnId, runAttemptId: scope?.runAttemptId };
}

export type LinkedChat = NonNullable<ReturnType<typeof localLinkedChat> | ReturnType<typeof cloudLinkedChat>>;
