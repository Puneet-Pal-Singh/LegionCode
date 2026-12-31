import { cloudLinkedChat, linkedChatKey, linkedChatPresentation } from "@legioncode/sdk";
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

function linkedChat(chat: Chat, session?: HostedSession): Subagent {
  const { linked } = chat;
  const { activeRequest, status } = linkedChatPresentation(linked.state);
  return {
    id: linkedChatKey(linked.binding),
    name: chat.title,
    chat: { ...linked, id: chat.id, location: chat.location, phase: chat.phase },
    activeRequest,
    report: {
      title: chat.title, provider: linked.provider, reportedModel: null, replies: [], status,
      firstObservedAt: session?.createdAt, lastObservedAt: session?.updatedAt,
    },
    detail: <div className="flex items-center justify-between gap-2 text-sm">
      <span className="mr-auto">{chat.location}</span>
      {chat.retry && <button type="button" onClick={chat.retry} className="shrink-0 rounded-lg px-2 py-1 text-xs hover:bg-white/10">
        Retry activity
      </button>}
      <LinkedWorkerStop key={JSON.stringify([chat.binding, linked.runId, linked.turnId, "runAttemptId" in linked && linked.runAttemptId])} title={chat.title} stop={chat.stop} />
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
      const linked = row.linked;
      if (!linked || linked.binding.location !== "Local" || linked.binding.id !== row.id ||
          linked.binding.parentThreadId !== local.peer.sourceId || row.parentThreadId !== local.peer.sourceId ||
          rows.some(agent => agent.id === linkedChatKey(linked.binding))) continue;
      rows.push(linkedChat({
        id: row.id, title: row.title || "Local chat", location: "Local",
        linked, phase: linkedChatPresentation(linked.state).phase, open: () => local.peer.open(row.id),
      }));
    }
    const cloud = new Map(chats.filter(chat => chat.location === "Cloud").map(chat => [linkedChatKey(chat.linked.binding), chat]));
    if (host) for (const session of sessions.values()) {
      const linked = cloudLinkedChat(session);
      if (!linked || linked.binding.owner !== host.owner || linked.binding.workspaceId !== host.workspaceId ||
          linked.binding.dispatch.source.kind !== host.source.kind || linked.binding.dispatch.source.id !== host.source.id) continue;
      const chat = cloud.get(linkedChatKey(linked.binding));
      const current = chat && chat.client === host.client && chat.binding === workerBinding(session) ? chat : undefined;
      rows.push(linkedChat(current ?? {
        linked, id: session.id, title: workerTitle(session), location: "Cloud",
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
