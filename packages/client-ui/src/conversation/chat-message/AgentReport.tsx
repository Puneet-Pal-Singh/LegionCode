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
function readableReport(text: string) {
  const split = text.indexOf("\n");
  if (split < 0) return text;
  const question = text.startsWith("A project chat asks for information.");
  const report = text.startsWith("Report the Cloud workers’ actions,") || text.startsWith("Summarize the Cloud results.");
  if (!question && !report) return text;
  try {
    const body: unknown = JSON.parse(text.slice(split + 1));
    if (question) return typeof body === "string" ? body : text;
    const rows = batch.safeParse(body);
    if (!rows.success) return text;
    return rows.data.map(row => {
      const answer = row.answer?.trim() || row.issue || row.phase;
      return rows.data.length === 1 ? answer : "Worker " + row.worker + " · " + answer;
    }).join("\n\n");
  } catch {
    return text;
  }
}

export function AgentReport({ sender, text }: { sender: string; text: string }) {
  const { byId, origin } = useChatDirectory();
  const link = byId(sender);
  const localParent = sender === origin?.id && origin.dispatch?.source.kind === "local";
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const preview = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const body = useMemo(() => readableReport(text), [text]);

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
        <span className="shrink-0">Sent by LegionCode from</span>
        <ChatLink chat={link} icon={null} />
      </> : <span>{localParent ? "Sent by LegionCode from a local chat" : "Sent by LegionCode"}</span>}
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
