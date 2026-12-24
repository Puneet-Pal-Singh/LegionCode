import { cloudReportSender, ThreadIdSchema } from "@repo/platform-protocol";
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { z } from "zod";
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
  const { byId, origin } = useChatDirectory();
  const link = byId(sender);
  const localParent = sender === origin?.id && origin.dispatch?.source.kind === "local";
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const body = useMemo(() => readableReport(text), [text]);
  return <div className="min-w-0 text-[length:var(--lc-text-body)] leading-6 text-zinc-400">
    <div className="flex min-w-0 items-center gap-1.5">
      {link ? <>From <ChatLink chat={link} /></> : <span>{localParent ? "From local parent chat" : "Agent message"}</span>}
      <button type="button" className="shrink-0 rounded p-1 hover:text-white focus-visible:outline-2"
        aria-controls={id} aria-expanded={expanded} aria-label={expanded ? "Hide agent message" : "Show agent message"}
        onClick={() => setExpanded(value => !value)}>
        <ChevronDown size={14} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
      </button>
    </div>
    <p id={id} hidden={!expanded} className="mt-1 max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</p>
  </div>;
}
