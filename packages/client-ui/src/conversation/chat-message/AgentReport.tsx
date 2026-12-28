import { cloudReportSender, ThreadIdSchema } from "@repo/platform-protocol";
import { ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { LegionCodeMark } from "../../LegionCodeMark.js";
import { cn } from "../../classnames.js";
import { ChatLink, useChatDirectory } from "./ChatLink.js";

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
  answer: z.string().nullish(), issue: z.string().nullish(),
})).min(1).max(2);

// Decode only the two known delivery envelopes. Sender identity and links
// always come from the authenticated thread, never from JSON in the body.
function readableReport(text: string): { body: string; combined?: boolean } {
  const split = text.indexOf("\n");
  if (split < 0) return { body: text };
  const question = text.startsWith("A project chat asks for information.");
  const report = text.startsWith("Report the Cloud workers’ actions,") || text.startsWith("Summarize the Cloud results.");
  if (!question && !report) return { body: text };
  try {
    const body: unknown = JSON.parse(text.slice(split + 1));
    if (question) return { body: typeof body === "string" ? body : text };
    const rows = batch.safeParse(body);
    if (!rows.success) return { body: text };
    const combined = rows.data.length > 1;
    const message = rows.data.map((row, index) => {
      const answer = row.answer?.trim() || row.issue || row.phase;
      return combined ? "Cloud chat " + (index + 1) + " · " + answer : answer;
    }).join("\n\n");
    return { body: message, combined };
  } catch {
    return { body: text };
  }
}

// A batch is delivered under the first chat's receipt. Only link its sibling
// when the saved dispatch records uniquely identify the same launch.
function secondSource({ host, related, byId }: ReturnType<typeof useChatDirectory>, sender: string) {
  const first = related.find(session => session.id === sender)?.dispatch;
  if (!host || !first || first.worker !== 1 || first.source.kind !== host.source.kind ||
      first.source.id !== host.source.id) return null;
  const matches = related.filter(({ dispatch }) => dispatch?.worker === 2 &&
    dispatch.source.kind === first.source.kind && dispatch.source.id === first.source.id &&
    dispatch.turnId === first.turnId && dispatch.attemptId === first.attemptId &&
    dispatch.proposalId === first.proposalId &&
    dispatch.destination.repositoryId === first.destination.repositoryId &&
    dispatch.destination.branch === first.destination.branch &&
    dispatch.destination.revision === first.destination.revision &&
    dispatch.destination.environmentId === first.destination.environmentId &&
    dispatch.destination.snapshotId === first.destination.snapshotId &&
    dispatch.destination.authority === first.destination.authority);
  return matches.length === 1 && matches[0] ? byId(matches[0].id) : null;
}

export function AgentReport({ sender, text }: { sender: string; text: string }) {
  const directory = useChatDirectory();
  const { byId, origin } = directory;
  const { body, combined } = useMemo(() => readableReport(text), [text]);
  const second = combined ? secondSource(directory, sender) : null;
  const link = combined && !second ? null : byId(sender);
  const localParent = sender === origin?.id && origin.dispatch?.source.kind === "local";
  const attribution = combined ? "Sent by LegionCode from 2 Cloud chats"
    : localParent ? "Sent by LegionCode from a local chat" : "Sent by LegionCode";
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const preview = useRef<HTMLParagraphElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const node = preview.current;
    if (!node || expanded) return;
    const measure = () => setOverflow(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [body, expanded]);

  return <div className="ml-auto flex w-fit min-w-0 max-w-[92%] flex-col items-end gap-1.5 sm:max-w-[70%]">
    <div className="flex max-w-full items-center justify-end gap-1.5 text-[length:var(--lc-text-meta)] text-[var(--lc-color-text-secondary)]">
      <LegionCodeMark className="size-4 shrink-0" />
      {link ? <>
        <span>Sent by LegionCode from</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <ChatLink chat={link} icon={null} />
          {second && <><span>and</span><ChatLink chat={second} icon={null} /></>}
        </span>
      </> : <span>{attribution}</span>}
    </div>
    <div className="max-w-full rounded-2xl bg-[var(--lc-color-surface-elevated)] px-4 py-2.5 text-left text-[length:var(--lc-text-body)] leading-relaxed text-[var(--lc-color-text-primary)]">
      <p id={id} ref={preview} dir="auto"
        className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", !expanded && "line-clamp-2")}>{body}</p>
      {(expanded || overflow) && (
        <button type="button" className="mt-2 inline-flex items-center gap-1 rounded hover:underline focus-visible:outline-2"
          aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? "Show less" : "Show more"}
          <ChevronDown size={16} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
        </button>
      )}
    </div>
  </div>;
}
