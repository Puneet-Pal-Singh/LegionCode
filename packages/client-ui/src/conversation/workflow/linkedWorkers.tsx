import { LinkedWorkerStop } from "./LinkedWorkerStop.js";
import { useMemo } from "react";
import type { useChatDirectory } from "../chat-message/ChatLink.js";
import type { WorkflowRequest } from "@legioncode/sdk";
import type { HostedSession } from "@repo/platform-protocol";
import { cloudChildren, workerTitle, type CloudHost } from "../hosted/cloudDispatch.js";
import { savedWorkerPhase } from "../hosted/useCloudWorkerEvidence.js";
import { useStartedChats } from "../hosted/StartedChatDirectory.js";
import { usePublishSubagents, useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

type Chat = ReturnType<typeof useStartedChats>[number];
type Location = Chat["location"];
const empty: readonly Chat[] = [];

function status(session: HostedSession): Subagent["report"]["status"] {
  switch (session.status) {
    case "completed": case "failed": return session.status;
    case "waiting_for_approval": case "running": return session.activeRunId ? "working" : "unknown";
    case "paused": return savedWorkerPhase(session) === "Stopped" ? "interrupted" : "unknown";
    default: return "unknown";
  }
}

// A related repository is insufficient. The saved dispatch must name this
// exact source. A local source can target a different Cloud project.
export function linkedSessions(host: CloudHost | null) {
  if (!host?.workspaceId) return [];
  const source = host.source;
  const parent = host.sessions.find(row => row.id === source.id && !row.archivedAt &&
    row.workspaceId === host.workspaceId && row.userId === host.owner);
  if (source.kind === "hosted" && (!parent || parent.dispatch)) return [];
  const counts = new Map<string, number>();
  for (const row of host.sessions) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  return cloudChildren(host).filter(row => row.id !== source.id && counts.get(row.id) === 1 &&
    (source.kind === "local" || (!!parent?.repository && row.repository === parent.repository)));
}

export function matchesLaunch(session: HostedSession, request: WorkflowRequest) {
  const { dispatch } = session;
  return !!dispatch && !!request.launch && dispatch.proposalId === request.requestId &&
    dispatch.turnId === request.launch.turnId && dispatch.attemptId === request.launch.runAttemptId &&
    (dispatch.source.kind !== "local" || dispatch.source.id === request.launch.threadId);
}

function linkedChat(chat: Chat, session?: HostedSession, host?: CloudHost): Subagent {
  const dispatch = session?.dispatch;
  const localStatus = chat.phase === "Working" || chat.phase === "Waiting for approval" ||
    chat.phase === "Waiting for input" ? "working" : chat.phase === "Completed" ? "completed" :
      chat.phase === "Failed" ? "failed" : chat.phase === "Stopped" ? "interrupted" : "unknown";
  return {
    id: JSON.stringify(["chat", chat.location, chat.id, dispatch?.turnId, dispatch?.attemptId, dispatch?.requestId]),
    name: chat.title,
    chat: {
      id: chat.id, location: chat.location, phase: chat.phase,
      source: dispatch && { ...dispatch.source, workspaceId: session?.workspaceId },
    },
    activeRequest: session?.activeRunId && session.status === "waiting_for_approval" ? "approval" :
      session?.waitingForInputTurnId ? "user_input" : undefined,
    report: {
      title: chat.title, provider: "native", reportedModel: null, replies: [],
      status: session ? status(session) : localStatus,
      firstObservedAt: session?.createdAt, lastObservedAt: session?.updatedAt,
    },
    detail: <div className="flex items-center justify-between gap-2 text-sm">
      <span className="mr-auto">{chat.location}</span>
      <LinkedWorkerStop title={chat.title} session={session} client={host?.client} local={chat.stop} />
      <button type="button" onClick={chat.open} className="shrink-0 rounded-lg px-2 py-1 hover:bg-white/10">
        Open chat
      </button>
    </div>,
  };
}

export function usePublishLinkedWorkers({ host, local }: ReturnType<typeof useChatDirectory>) {
  const entries = useStartedChats();
  const chats = entries.length ? entries : empty;
  const workers = useMemo(() => {
    const rows = chats.filter(chat => chat.location === "Local").map(chat => linkedChat(chat));
    if (local) for (const row of local.rows) {
      if (row.id === local.peer.sourceId || row.parentThreadId !== local.peer.sourceId ||
          rows.some(agent => agent.chat?.id === row.id)) continue;
      rows.push(linkedChat({
        id: row.id, title: row.title || "Local chat", location: "Local",
        phase: row.busy ? "Working" : "Idle", open: () => local.peer.open(row.id),
      }));
    }
    if (host) for (const session of linkedSessions(host)) {
      rows.push(linkedChat({
        id: session.id, title: workerTitle(session), location: "Cloud",
        phase: savedWorkerPhase(session), open: () => host.open(session.id),
      }, session, host));
    }
    return rows;
  }, [chats, host, local]);
  usePublishSubagents(workers);
}

export function useWorkerLinks() {
  const directory = useSubagentWorkspace();
  return (location: Location, id: string) => {
    const worker = directory?.agents.find(row => row.chat?.id === id && row.chat.location === location);
    return worker && directory ? () => directory.open(worker.id) : undefined;
  };
}
