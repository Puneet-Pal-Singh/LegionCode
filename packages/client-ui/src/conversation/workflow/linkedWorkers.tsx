import { LinkedWorkerStop } from "./LinkedWorkerStop.js";
import { useMemo } from "react";
import type { useChatDirectory } from "../chat-message/ChatLink.js";
import { useCloudSessions } from "./cloudRoster.js";
import type { HostedSession } from "@repo/platform-protocol";
import { workerTitle } from "../hosted/cloudDispatch.js";
import { savedWorkerPhase } from "../hosted/useCloudWorkerEvidence.js";
import { useStartedChats, workerBinding } from "../hosted/StartedChatDirectory.js";
import { usePublishSubagents, useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

type Chat = ReturnType<typeof useStartedChats>[number];
type Location = Chat["location"];
const empty: readonly Chat[] = [];

function status(phase: string): Subagent["report"]["status"] {
  switch (phase) {
    case "Completed": case "Needs review": return "completed";
    case "Failed": return "failed";
    case "Stopped": return "interrupted";
    case "Preparing": case "Reconnecting": case "Queued": case "Working": case "Stopping": case "Retry scheduled":
    case "Waiting for input": case "Waiting for approval": return "working";
    default: return "unknown";
  }
}

function linkedChat(chat: Chat, session?: HostedSession): Subagent {
  const dispatch = session?.dispatch;
  return {
    id: JSON.stringify(["chat", chat.location, chat.id, dispatch?.turnId, dispatch?.attemptId, dispatch?.requestId]),
    name: chat.title,
    chat: {
      id: chat.id, location: chat.location, phase: chat.phase,
      source: dispatch && { ...dispatch.source, workspaceId: session?.workspaceId },
    },
    activeRequest: chat.phase === "Waiting for approval" ? "approval" :
      chat.phase === "Waiting for input" ? "user_input" : undefined,
    report: {
      title: chat.title, provider: "native", reportedModel: null, replies: [],
      status: status(chat.phase),
      firstObservedAt: session?.createdAt, lastObservedAt: session?.updatedAt,
    },
    detail: <div className="flex items-center justify-between gap-2 text-sm">
      <span className="mr-auto">{chat.location}</span>
      {chat.retry && <button type="button" onClick={chat.retry} className="shrink-0 rounded-lg px-2 py-1 text-xs hover:bg-white/10">
        Retry activity
      </button>}
      <LinkedWorkerStop key={chat.binding ?? chat.stop?.runId} title={chat.title} stop={chat.stop} />
      <button type="button" onClick={chat.open} className="shrink-0 rounded-lg px-2 py-1 hover:bg-white/10">
        Open chat
      </button>
    </div>,
  };
}

export function usePublishLinkedWorkers({ host, local }: ReturnType<typeof useChatDirectory>) {
  const sessions = useCloudSessions();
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
    const cloud = new Map(chats.filter(chat => chat.location === "Cloud").map(chat => [chat.id, chat]));
    if (host) for (const session of sessions.values()) {
      const chat = cloud.get(session.id);
      const current = chat && chat.client === host.client && chat.binding === workerBinding(session) ? chat : undefined;
      rows.push(linkedChat(current ?? {
        id: session.id, title: workerTitle(session), location: "Cloud",
        phase: savedWorkerPhase(session), open: () => host.open(session.id),
      }, session));
    }
    return rows;
  }, [chats, host, local, sessions]);
  usePublishSubagents(workers);
}

export function useWorkerLinks() {
  const directory = useSubagentWorkspace();
  return (location: Location, id: string) => {
    const worker = directory?.agents.find(row => row.chat?.id === id && row.chat.location === location);
    return worker && directory ? () => directory.open(worker.id) : undefined;
  };
}
