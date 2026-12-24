import { cloudReportSender, ThreadIdSchema } from "@repo/platform-protocol";
import { ArrowUpRight, MessagesSquare } from "lucide-react";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { CloudWorkerHost } from "../hosted/CloudWorkers.js";
import type { LocalPeer } from "../hosted/cloudDispatch.js";

type PeerList = { peer: LocalPeer; titles: Map<string, string> };
const LocalSources = createContext<PeerList | null>(null);

// Resolve visible local senders once per transcript, including when Desktop
// has no Cloud account. The host validates the active grant and workspace.
export function AgentReportSources({ peer, ids, children }: {
  peer?: LocalPeer; ids?: ReadonlyMap<string, string>; children: ReactNode;
}) {
  const [list, setList] = useState<PeerList>();
  const senders = ids && Array.from(ids.values()).filter(id => id.startsWith("agent-report-thr_")).join(",");
  useEffect(() => {
    if (!peer || !senders) return;
    let stale = false;
    void peer.list().then(rows => {
      if (!stale) setList({ peer, titles: new Map(rows.map(row => [row.id, row.title])) });
    }).catch(() => { if (!stale) setList(undefined); });
    return () => { stale = true; };
  }, [peer, senders]);
  return <LocalSources.Provider value={list && list.peer === peer && senders ? list : null}>{children}</LocalSources.Provider>;
}

// Only saved delivery identities carry attribution. Never interpret message
// text, a suggested link or a model's role claim as a navigation target.
export function reportSource(requestId: string) {
  if (requestId.startsWith("agent-report-thr_")) {
    const parsed = ThreadIdSchema.safeParse(/^agent-report-(thr_.+)-[a-f0-9]{12}$/u.exec(requestId)?.[1]);
    return parsed.success ? parsed.data : null;
  }
  try {
    return cloudReportSender(requestId);
  } catch {
    // Older user-chosen identifiers may share the prefix.
    return null;
  }
}

export function AgentReport({ sender, text }: { sender: string; text: string }) {
  const host = useContext(CloudWorkerHost);
  const local = useContext(LocalSources);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const source = host?.workspaceId && sender !== host.source.id && host.sessions.find(session =>
    session.id === sender && !session.archivedAt && session.userId === host.owner &&
    session.workspaceId === host.workspaceId && (!session.dispatch || session.dispatch.owner === host.owner));
  const link = source && host ? { title: source.title || "Cloud chat", open: () => host.open(source.id) }
    : local && sender !== local.peer.sourceId && local.titles.has(sender)
      ? { title: local.titles.get(sender) || "Local chat", open: () => local.peer.open(sender) } : null;
  return <div className="w-fit max-w-full rounded-2xl bg-white/[0.05] px-3.5 py-2 text-sm text-zinc-300">
    <div className="flex min-w-0 items-center gap-2">
      <MessagesSquare size={15} aria-hidden="true" className="shrink-0 text-zinc-400" />
      {link ? <button type="button" onClick={link.open}
        className="flex min-w-0 items-center gap-1 text-left hover:text-white hover:underline">
        <span className="truncate">From {link.title}</span>
        <ArrowUpRight size={13} aria-hidden="true" className="shrink-0" />
      </button> : <span>Agent message</span>}
      <button type="button" className="ml-auto shrink-0 px-1 py-0.5 text-xs text-zinc-400 hover:text-white"
        aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? "Show less" : "Show more"}
      </button>
    </div>
    <p id={id} hidden={!expanded} className="mt-2 max-w-prose leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
  </div>;
}
