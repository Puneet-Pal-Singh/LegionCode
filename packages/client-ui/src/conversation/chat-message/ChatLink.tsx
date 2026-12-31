import { MessageCircle, type LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useMarkdownLinkPreview } from "../../MarkdownLink.js";
import { cn } from "../../classnames.js";
import { CloudWorkerHost } from "../hosted/CloudWorkers.js";
import type { LocalPeer } from "../hosted/cloudDispatch.js";

type Peers = { peer: LocalPeer; rows: Awaited<ReturnType<LocalPeer["list"]>> };
const LocalSources = createContext<Peers | null>(null);

// Desktop validates the active workspace grant. Never reuse a listing from
// another thread or account, including while a new listing is in flight.
export function ChatSources({ peer, revision, children }: {
  peer?: LocalPeer; revision?: number; children: ReactNode;
}) {
  const [list, setList] = useState<Peers>();
  useEffect(() => {
    if (!peer) return;
    let stale = false;
    void peer.list().then(rows => {
      if (!stale) setList({ peer, rows });
    }).catch(() => { if (!stale) setList(undefined); });
    return () => { stale = true; };
  }, [peer, revision]);
  return <LocalSources.Provider value={list?.peer === peer ? list ?? null : null}>{children}</LocalSources.Provider>;
}

export type ChatDestination = { title: string; detail: string; open: () => void };

export function useChatDirectory() {
  const host = useContext(CloudWorkerHost);
  const local = useContext(LocalSources);
  const sessions = host?.workspaceId ? host.sessions.filter(s =>
    !s.archivedAt && s.userId === host.owner && s.workspaceId === host.workspaceId &&
    (!s.dispatch || s.dispatch.owner === host.owner)) : [];
  const origin = sessions.find(s => s.id === host?.source.id);
  const related = sessions.filter(s => s.id !== host?.source.id && (origin
    ? !!origin.repository && s.repository === origin.repository
    : host?.source.kind === "local" && s.dispatch?.source.kind === "local" && s.dispatch.source.id === host.source.id));

  function byId(id: string, location?: "Local" | "Cloud"): ChatDestination | null {
    const session = related.find(s => s.id === id);
    if (location !== "Local" && host && session) return {
      title: session.title || "Cloud chat",
      detail: [session.repository, session.status.replaceAll("_", " ")].filter(Boolean).join(" · "),
      open: () => host.open(session.id),
    };
    if (location === "Cloud") return null;
    const row = local?.rows.find(r => r.id === id && r.id !== local.peer.sourceId);
    return row && local ? {
      title: row.title || "Local chat", detail: row.busy ? "Local chat · running" : "Local chat",
      open: () => local.peer.open(row.id),
    } : null;
  }
  return { host, origin, related, local, byId };
}

export function ChatLink({ chat, action, icon: Icon = MessageCircle, className }: {
  chat: ChatDestination; action?: string; icon?: LucideIcon | null; className?: string;
}) {
  const { trigger, preview } = useMarkdownLinkPreview<HTMLButtonElement>(chat.title, chat.detail);
  return <>
    <button {...trigger} type="button" onClick={chat.open}
      className={cn("group inline-flex min-w-0 max-w-full items-center rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2",
        action ? "gap-2.5 text-zinc-400 hover:text-zinc-100 focus-visible:text-zinc-100" : "gap-1.5 text-[#71baff]", className)}>
      {Icon && <Icon aria-hidden="true" className="size-[1em] shrink-0" />}
      {action && <span className="shrink-0">{action}</span>}
      <span className={cn("min-w-0 truncate decoration-dotted underline-offset-2 group-hover:underline group-focus-visible:underline",
        action && "group-hover:text-[#71baff] group-focus-visible:text-[#71baff]")}>{chat.title}</span>
    </button>
    {preview}
  </>;
}
