import { projectConversationHistoryMessages, startedChats, type AppServerClient, type LifecycleProjection } from "@legioncode/sdk";
import { MessageCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { safeChatText } from "../hosted/chatExchange.js";
import type { LocalPeer } from "../hosted/cloudDispatch.js";
import { useChatDirectory, type ChatDestination } from "./ChatLink.js";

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
  return <button ref={button} type="button" onClick={open} aria-label={"Open chat " + title}
    className="flex min-h-20 w-full items-center gap-4 px-5 py-3 text-left hover:bg-current/5 focus-visible:outline-offset-[-3px] sm:gap-6 sm:px-8">
    <MessageCircle aria-hidden size={26} className="shrink-0 text-[var(--lc-color-text-secondary)]" />
    <span className="min-w-0">
      <span className="block truncate text-[15px] font-medium leading-6">{title}</span>
      <span className="block truncate text-sm text-[var(--lc-color-text-secondary)]">
        {reader && preview?.reader === reader ? preview.text : detail}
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
  const { host, local, related, byId } = useChatDirectory();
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
        rows.set(id, { ...chat, id, title: live?.title || chat.title, detail: "Local · " + phase,
          reader: phase === "Completed" || phase === "Idle" ? local.peer : undefined });
      } else {
        const session = related.find(s => s.id === id);
        const dispatch = session?.dispatch;
        if (!host || !session || !dispatch || dispatch.source.kind !== host.source.kind ||
            dispatch.source.id !== host.source.id || dispatch.turnId !== projection.turnId ||
            dispatch.attemptId !== projection.runtimeAttempt?.runAttemptId || dispatch.proposalId !== request?.requestId) continue;
        rows.set(id, { ...chat, id, detail: "Cloud · " + session.status.replaceAll("_", " "),
          reader: session.status === "completed" ? host.client : undefined });
      }
    }
  }
  if (!rows.size) return null;
  return <section aria-label="Chats started by this turn"
    className="my-3 w-full overflow-hidden rounded-[20px] border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface-elevated)]">
    <div className="max-h-[22.5rem] divide-y divide-[var(--lc-color-border-subtle)] overflow-y-auto overscroll-contain">
      {Array.from(rows.values(), row => <ChatRow key={row.id} {...row} />)}
    </div>
    <div className="border-t border-[var(--lc-color-border-subtle)] px-6 py-5 text-sm text-[var(--lc-color-text-secondary)]">
      {rows.size} {rows.size === 1 ? "chat" : "chats"}
    </div>
  </section>;
}
