import { cloudReportSender, ThreadIdSchema } from "@repo/platform-protocol";
import { ArrowUpRight, MessagesSquare } from "lucide-react";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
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

const batch = z.array(z.object({
  worker: z.number().int().min(1).max(2), phase: z.string(),
  answer: z.string().optional(), command: z.string().nullish(), issue: z.string().nullish(),
  activity: z.array(z.string()),
})).min(1).max(2);

// Decode only the two known delivery envelopes. Sender identity and links
// always come from the authenticated thread, never from JSON in the body.
function readableReport(text: string) {
  const split = text.indexOf("\n");
  if (split < 0) return text;
  const question = text.startsWith("A project chat asks for information.");
  if (!question && !text.startsWith("Report the Cloud workers’ actions,")) return text;
  try {
    const body: unknown = JSON.parse(text.slice(split + 1));
    if (question) return typeof body === "string" ? body : text;
    const rows = batch.safeParse(body);
    if (!rows.success) return text;
    const summaries = rows.data.map(row =>
      [`Worker ${row.worker}`, row.phase, row.answer || row.issue || row.command].filter(Boolean).join(" · "));
    const details = rows.data.flatMap(row => {
      const lines = [row.issue, row.command].filter(line => line && !row.activity.includes(line)).concat(row.activity);
      return lines.length ? [`Worker ${row.worker} activity\n${lines.join("\n")}`] : [];
    });
    return [summaries.join("\n"), ...details].join("\n\n");
  } catch {
    return text;
  }
}

export function AgentReport({ sender, text }: { sender: string; text: string }) {
  const host = useContext(CloudWorkerHost);
  const local = useContext(LocalSources);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const body = useMemo(() => readableReport(text), [text]);
  const preview = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = preview.current;
    if (!element || expanded) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [body, expanded]);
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
      {(clipped || expanded) && <button type="button" className="ml-auto shrink-0 px-1 py-0.5 text-xs text-zinc-400 hover:text-white"
        aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? "Show less" : "Show more"}
      </button>}
    </div>
    <p ref={preview} id={id}
      className={`mt-1 max-w-prose leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-2"}`}>
      {body}
    </p>
  </div>;
}
