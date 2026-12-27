import { projectConversationHistoryMessages, startedChats, type AppServerClient, type LifecycleProjection } from "@legioncode/sdk";
import { MessageCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { safeChatText } from "../hosted/chatExchange.js";
import { pausedWorkerLabel, type LocalPeer } from "../hosted/cloudDispatch.js";
import { useChatDirectory, type ChatDestination } from "./ChatLink.js";
import { useStartedChats } from "../hosted/StartedChatDirectory.js";
import type { ChatInterfaceEntry } from "../chat-interface/chatEntries.js";

type Row = ChatDestination & { id: string; reader?: LocalPeer | AppServerClient };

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

function ChatRow({ id, reader, title, detail, open }: Row) {
  const button = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<{ reader: Row["reader"]; text: string }>();
  useEffect(() => {
    if (!reader || !button.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void latestAnswer(reader, id, controller.signal).then(answer => {
        if (!controller.signal.aborted && answer?.trim()) {
          setPreview({ reader, text: safeChatText(answer.trim(), 240) });
        }
      }).catch(() => { /* Keep the authoritative status if history is unavailable. */ });
    });
    observer.observe(button.current);
    return () => { controller.abort(); observer.disconnect(); };
  }, [id, reader]);
  const answer = reader && preview?.reader === reader ? preview.text : undefined;
  return <button ref={button} type="button" onClick={open} aria-label={"Open chat " + title + " · " + detail}
    title={answer || title + " · " + detail}
    className="group flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-current/5 focus-visible:outline-2 focus-visible:outline-offset-[-2px]">
    <MessageCircle aria-hidden size={16} className="shrink-0 text-[#71baff]" />
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 flex-col gap-x-3 @xs:flex-row @xs:items-baseline">
        <span className="min-w-0 flex-1 truncate text-sm font-medium leading-5 text-[var(--lc-color-text-primary)] group-hover:text-[#71baff] group-focus-visible:text-[#71baff]">{title}</span>
        <span className="shrink-0 text-xs leading-4 text-[var(--lc-color-text-secondary)]">{detail}</span>
      </span>
    </span>
  </button>;
}

export function StartedChats({ projection }: { projection: LifecycleProjection }) {
  if (!projection.items.some(item => item.request?.form?.cloudAssignments ||
      item.request?.form?.chatExchange?.action === "start_child_chats")) return null;
  return <LaunchList projection={projection} />;
}

function LaunchList({ projection }: { projection: LifecycleProjection }) {
  const rows = launchRows(projection, useChatDirectory());
  return <ChatCards rows={rows} label="Chats started by this turn" />;
}

function launchRows(projection: LifecycleProjection, { host, local, related, byId }: ReturnType<typeof useChatDirectory>) {
  const rows = new Map<string, Row>();
  for (const { request } of projection.items) {
    for (const { id, local: isLocal } of startedChats(request)) {
      const chat = byId(id);
      if (!chat || rows.has(id)) continue;
      if (isLocal) {
        if (!local) continue;
        const target = local.rows.find(r => r.id === id && r.parentThreadId === local.peer.sourceId);
        if (!target) continue;
        const live = host?.localChats?.find(r => r.id === id);
        const phase = live?.phase ?? (target.busy ? "Working" : "Idle");
        rows.set(id, { ...chat, id, title: live?.title || chat.title, detail: "Local · " + (phase === "Completed" ? "Done" : phase),
          reader: phase === "Completed" || phase === "Idle" ? local.peer : undefined });
      } else {
        const session = related.find(s => s.id === id);
        const dispatch = session?.dispatch;
        if (!host || !session || !dispatch || dispatch.source.kind !== host.source.kind ||
            dispatch.source.id !== host.source.id || dispatch.turnId !== projection.turnId ||
            dispatch.attemptId !== projection.runtimeAttempt?.runAttemptId || dispatch.proposalId !== request?.requestId) continue;
        const phase = session.status === "paused" ? pausedWorkerLabel(session) :
          session.status[0]?.toUpperCase() + session.status.slice(1).replaceAll("_", " ");
        rows.set(id, { ...chat, id, detail: "Cloud · " + (phase === "Completed" ? "Done" : phase),
          reader: session.status === "completed" ? host.client : undefined });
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
  if (!chats.length) return null;
  const rows = new Map<string, Row>();
  for (const { id, title, location, phase, open } of chats) {
    rows.set(id, { id, title, detail: location + " · " + (phase === "Completed" ? "Done" : phase), open });
  }
  for (const entry of entries) {
    if (entry.kind !== "workflow" || !entry.projection.terminal ||
        !entry.projection.items.some(item => item.request?.form?.cloudAssignments ||
          item.request?.form?.chatExchange?.action === "start_child_chats")) continue;
    for (const id of launchRows(entry.projection, directory).keys()) rows.delete(id);
    if (!rows.size) return null;
  }
  return <ChatCards rows={rows} label="Chats started in this conversation" />;
}

function ChatCards({ rows, label }: { rows: Map<string, Row>; label: string }) {
  if (!rows.size) return null;
  return <section aria-label={label}
    className="@container my-2 w-full overflow-hidden rounded-xl border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface-elevated)]">
    <div className="max-h-60 divide-y divide-[var(--lc-color-border-subtle)] overflow-y-auto overscroll-contain">
      {Array.from(rows.values(), row => <ChatRow key={row.id} {...row} />)}
    </div>
    {rows.size > 4 && <div className="border-t border-[var(--lc-color-border-subtle)] px-3 py-1.5 text-xs text-[var(--lc-color-text-secondary)]">
      {rows.size} chats
    </div>}
  </section>;
}
