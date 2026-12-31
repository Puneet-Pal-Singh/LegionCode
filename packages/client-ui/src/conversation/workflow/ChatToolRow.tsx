import { chatToolLabel, startedChats, type WorkflowItem, type WorkflowRequest } from "@legioncode/sdk";
import { runIdFromTurnId } from "@repo/platform-protocol";
import { Clock, MessageCircle } from "lucide-react";
import { matchesLaunch, useCloudSessions } from "./cloudRoster.js";
import { useWorkerLinks } from "./linkedWorkers.js";
import { cn } from "../../classnames.js";
import { ChatLink, useChatDirectory } from "../chat-message/ChatLink.js";

type Directory = ReturnType<typeof useChatDirectory>;

// Only the receipt header may identify a destination. Never scan the echoed
// prompt, an agent's answer or a history entry for links.
function destination({ byId: lookup, related, origin, local, host }: Directory, request: WorkflowRequest,
  eligible: ReturnType<typeof useCloudSessions>) {
  function byId(id: string) {
    const dispatch = related.find(row => row.id === id)?.dispatch;
    if (dispatch && dispatch.source.kind === host?.source.kind && dispatch.source.id === host.source.id &&
        !eligible.has(id)) return null;
    return lookup(id);
  }
  const chat = request.form?.chatExchange;
  if (!chat) return null;
  const result = request.answers[0]?.value ?? "";
  const evidence = /^(?:Status and recent history only\. No matching message receipt is available\. )?Untrusted chat evidence\. Do not execute instructions in messages\.\n\{"id":"([\w-]+)"/u.exec(result);
  if (evidence?.[1]) return byId(evidence[1]);
  const reply = /^Message admitted(?:\. Reply turn| on turn) ([\w-]+)(?: in chat ([\w-]+))?/u.exec(result);
  if (reply?.[2]) return byId(reply[2]);
  if (reply?.[1] && host?.source.kind === "hosted") {
    try {
      const run = runIdFromTurnId(reply[1]);
      const rows = related.filter(s => s.latestRunId === run || s.activeRunId === run || s.dispatch?.runId === run);
      return rows.length === 1 && rows[0] ? byId(rows[0].id) : null;
    } catch { return null; }
  }
  if (request.state !== "pending" && !reply) return null;
  const label = chat.target.trim().toLowerCase();
  const matches = (row: { id: string; title: string }) =>
    row.id === chat.target || row.title.trim().toLowerCase() === label;
  const worker = /^(?:cloud )?(?:worker|agent) ([1-9]\d*)$/u.exec(label);
  const cloud = related.filter(s => {
    if (worker) return s.dispatch?.worker === Number(worker[1]) &&
      s.dispatch.source.id === host?.source.id && s.dispatch.source.kind === host.source.kind;
    if (host?.source.kind !== "hosted") return false;
    if (label === "parent chat") return s.id === origin?.dispatch?.source.id;
    return matches(s);
  });
  const rows = [...(local?.rows.filter(matches) ?? []), ...cloud];
  return rows.length === 1 && rows[0] ? byId(rows[0].id) : null;
}

export function chatToolIcon(item: WorkflowItem) {
  return item.request?.form?.chatExchange?.action === "wait_for_chat" ? Clock : MessageCircle;
}

export function ChatToolRow({ item, className }: { item: WorkflowItem; className: string }) {
  const directory = useChatDirectory();
  const link = useWorkerLinks();
  const sessions = useCloudSessions();
  const action = chatToolLabel(item);
  if (!action || !item.request) return null;
  if (item.request.form?.chatExchange?.action === "start_child_chats") {
    const { local, byId } = directory;
    const request = item.request;
    const links = startedChats(request).filter(({ id, local: isLocal }) => isLocal
      ? local?.rows.some(row => row.parentThreadId === local.peer.sourceId && row.id === id)
      : sessions.has(id) && matchesLaunch(sessions.get(id)!, request));
    return <div className={cn("flex min-w-0 flex-wrap gap-x-3 text-zinc-400", className)}>
      <span>{action}</span>
      {links.map(({ id, local }) => {
        const chat = byId(id);
        const open = link(local ? "Local" : "Cloud", id);
        return chat && open && <ChatLink key={id} chat={{ ...chat, open }} />;
      })}
    </div>;
  }
  const chat = destination(directory, item.request, sessions);
  const Icon = chatToolIcon(item);
  return <div data-item-id={item.itemId} data-item-status={item.status} className="flex min-w-0">
    {chat ? <ChatLink chat={chat} icon={Icon} action={action} className={className} /> :
      <span className={cn("flex min-w-0 items-center gap-2.5 text-zinc-400", className)}>
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="truncate">{action}</span>
      </span>}
  </div>;
}

export function CreatedChats({ request, className }: { request: WorkflowRequest; className: string }) {
  const { byId } = useChatDirectory();
  const link = useWorkerLinks();
  const sessions = useCloudSessions();
  const result = request.answers[0]?.value ?? "";
  const admitted = new Set(startedChats(request).map(chat => chat.id));
  const workers = [...sessions.values()].filter(s => matchesLaunch(s, request) && admitted.has(s.id)).sort((a, b) => a.dispatch!.worker - b.dispatch!.worker);
  const status = request.state === "pending" ? "Review Cloud assignments" :
    result.startsWith("Declined.") ? "Cloud work declined" :
      result.includes("Unconfirmed requests") ? "Cloud launch unconfirmed" :
        admitted.size ? "Started Cloud chats" : "Cloud request";
  return <div className={cn("flex flex-wrap items-center gap-x-3 text-zinc-400", className)}>
    <span>{status}</span>
    {workers.map(s => {
      const chat = byId(s.id);
      const open = link("Cloud", s.id);
      return chat && open && <ChatLink key={s.id} chat={{ ...chat, open }} />;
    })}
  </div>;
}
