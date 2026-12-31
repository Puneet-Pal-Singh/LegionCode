import { projectConversationHistoryMessages, startedChats, type AppServerClient, type LifecycleProjection } from "@legioncode/sdk";
import { useEffect, useRef, useState } from "react";
import { chatAnswerPreview } from "../hosted/chatExchange.js";
import { savedWorkerPhase } from "../hosted/useCloudWorkerEvidence.js";
import type { LocalPeer } from "../hosted/cloudDispatch.js";
import { useCloudSessions, matchesLaunch } from "../workflow/cloudRoster.js";
import { usePublishLinkedWorkers, useWorkerLinks } from "../workflow/linkedWorkers.js";
import { useChatDirectory } from "./ChatLink.js";
import { StartedChatLabel, type StartedChatInfo } from "./StartedChatLabel.js";
import { replyActionsClass, replyCardClass, replyOpenClass, replyRowClass } from "./replyCardStyles.js";
import { useStartedChats, workerBinding } from "../hosted/StartedChatDirectory.js";
import type { ChatInterfaceEntry } from "../chat-interface/chatEntries.js";

type Row = StartedChatInfo & {
  id: string;
  open: () => void;
  reader?: LocalPeer | AppServerClient;
  preview?: string;
};

async function latestAnswer(reader: NonNullable<Row["reader"]>, id: string, signal: AbortSignal) {
  if ("read" in reader) {
    const messages = await reader.read(id);
    return messages.reverse().find(message => message.role === "assistant")?.text;
  }
  const page = await reader.getConversationHistoryPage({ session: id, limit: 24 }, signal);
  // Don't load a long transcript, or present an earlier answer as the latest.
  if (page.nextCursor) return;
  const last = projectConversationHistoryMessages(page.messages).reverse().find(m => m.source.role === "assistant");
  return last?.parts.flatMap(part => part.kind === "text" && part.text ? [part.text] : []).join(" ");
}

function ChatRow({ id, reader, title, location, phase, open, preview: savedPreview }: Row) {
  const inspect = useWorkerLinks()(location, id);
  const button = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<{ id: string; reader: Row["reader"]; text: string }>();
  useEffect(() => {
    if (!reader || !button.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void latestAnswer(reader, id, controller.signal).then(answer => {
        const text = chatAnswerPreview(answer);
        if (!controller.signal.aborted && text) setPreview({ id, reader, text });
      }).catch(() => { /* Keep the authoritative status if history is unavailable. */ });
    });
    observer.observe(button.current);
    return () => { controller.abort(); observer.disconnect(); };
  }, [id, reader]);
  const answer = reader && preview?.id === id && preview.reader === reader ? preview.text : savedPreview;
  return <button ref={button} type="button" onClick={inspect ?? open} aria-label={(inspect ? "View worker " : "Open chat ") + title + " · " + location}
    title={answer || title + " · " + location}
    className={replyRowClass + " group hover:bg-current/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px]"}>
    <StartedChatLabel title={title} location={location} phase={phase} preview={answer} />
    <span className={replyActionsClass + " group-hover:bg-current/5 group-focus-visible:bg-current/5"}>
      <span className={replyOpenClass}>{inspect ? "View" : "Open"}</span>
    </span>
  </button>;
}

export function StartedChats({ projection }: { projection: LifecycleProjection }) {
  if (!projection.items.some(item => item.request?.form?.cloudAssignments ||
      item.request?.form?.chatExchange?.action === "start_child_chats")) return null;
  return <LaunchList projection={projection} />;
}

function LaunchList({ projection }: { projection: LifecycleProjection }) {
  const rows = launchRows(projection, useChatDirectory(), useStartedChats(), useCloudSessions());
  return <ChatCards rows={rows} label="Chats started by this turn" />;
}

function launchRows(projection: LifecycleProjection, { host, local, byId }: ReturnType<typeof useChatDirectory>,
  chats: ReturnType<typeof useStartedChats>, allowed: ReturnType<typeof useCloudSessions>) {
  const rows = new Map<string, Row>();
  for (const { request } of projection.items) {
    for (const { id, local: isLocal } of startedChats(request)) {
      if (rows.has(id)) continue;
      if (isLocal) {
        // The scoped navigation list can load before the execution grant on refresh.
        // Only a verified peer may read a preview, but navigation needs no tool access.
        const saved = chats.find(row => row.location === "Local" && row.id === id);
        const target = local?.rows.find(r => r.id === id && r.parentThreadId === local.peer.sourceId);
        const chat = saved ?? (target && byId(id));
        if (!chat) continue;
        const phase = saved?.phase ?? (target?.busy ? "Working" : "Idle");
        rows.set(id, { ...chat, id, location: "Local", phase,
          reader: target && !target.busy && (phase === "Completed" || phase === "Idle") ? local?.peer : undefined });
      } else {
        const chat = byId(id);
        if (!chat) continue;
        const session = allowed.get(id);
        if (!host || !session || !request?.launch || !matchesLaunch(session, request) ||
            request.launch.turnId !== projection.turnId || request.launch.threadId !== projection.runtimeAttempt?.threadId ||
            request.launch.runAttemptId !== projection.runtimeAttempt.runAttemptId) continue;
        const live = chats.find(row => row.location === "Cloud" && row.id === id &&
          row.client === host.client && row.binding === workerBinding(session));
        const phase = live?.phase ?? savedWorkerPhase(session);
        const preview = live?.preview;
        rows.set(id, { ...chat, id, location: "Cloud", phase, preview,
          reader: !preview && session.status === "completed" ? host.client : undefined });
      }
    }
  }
  return rows;
}

// Direct launches have a source chat but no initiating turn. Never infer that
// a particular reply started them from its text or from their timestamps.
export function ConversationChats({ entries }: { entries: readonly ChatInterfaceEntry[] }) {
  const chats = useStartedChats();
  const directory = useChatDirectory();
  const allowed = useCloudSessions();
  usePublishLinkedWorkers(directory);
  if (!chats.length) return null;
  const rows = new Map<string, Row>();
  const { local } = directory;
  for (const chat of chats) {
    if (chat.location === "Cloud") {
      const session = allowed.get(chat.id);
      if (!session || chat.client !== directory.host?.client || chat.binding !== workerBinding(session)) continue;
    }
    const canRead = chat.location === "Local" && (chat.phase === "Completed" || chat.phase === "Idle") &&
      local?.rows.some(row => row.id === chat.id && row.parentThreadId === local.peer.sourceId && !row.busy);
    rows.set(chat.id, { ...chat, reader: canRead ? local?.peer : undefined });
  }
  for (const entry of entries) {
    if (entry.kind !== "workflow" || !entry.projection.terminal ||
        !entry.projection.items.some(item => item.request?.form?.cloudAssignments ||
          item.request?.form?.chatExchange?.action === "start_child_chats")) continue;
    for (const id of launchRows(entry.projection, directory, chats, allowed).keys()) rows.delete(id);
    if (!rows.size) return null;
  }
  return <ChatCards rows={rows} label="Chats started in this conversation" />;
}

function ChatCards({ rows, label }: { rows: Map<string, Row>; label: string }) {
  if (!rows.size) return null;
  return <section aria-label={label}
    className={replyCardClass + " @container overflow-hidden"}>
    <div className="max-h-[calc(17.5rem+4px)] divide-y divide-[var(--lc-color-border-subtle)] overflow-y-auto overscroll-contain">
      {Array.from(rows.values(), row => <ChatRow key={row.id} {...row} />)}
    </div>
    {rows.size > 4 && <div className="border-t border-[var(--lc-color-border-subtle)] px-4 py-1.5 text-[var(--lc-color-text-secondary)]">
      {rows.size} chats
    </div>}
  </section>;
}
