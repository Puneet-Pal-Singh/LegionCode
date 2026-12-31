import { cn } from "../../classnames.js";
import { WORKFLOW_CADENCE, WORKFLOW_RAIL } from "./workflowPresentation.js";
import { memo } from "react";
import { ChevronRight, MessageCircle } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { OutputMessage } from "../StoredOutput.js";
import { MessageActions } from "../chat-message/MessageActions.js";

export function WorkerReplyFooter({ text }: { text: string }) {
  return <footer className="w-fit">
    <OutputMessage.Provider value={undefined}>
      <MessageActions content={text} isUser={false} />
    </OutputMessage.Provider>
  </footer>;
}

// Child evidence supports normal Markdown and copy, but is never a root reply
// for artifact storage, export or first-response timing.
export const SubagentReply = memo(function SubagentReply({ text, truncated }: {
  text: string;
  truncated?: boolean;
}) {
  return (
    <article className="group mb-4 last:mb-0">
      <MarkdownMessageContent content={text} />
      {truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
      <WorkerReplyFooter text={text} />
    </article>
  );
});

export function WorkerUpdates({ reports }: {
  reports?: readonly { id: string; createdAt: string; target: string; name: string }[];
}) {
  if (!reports?.length) return null;
  const recipients = new Map(reports.map(report => [report.target, report.name]));
  return (
    <details className="group/updates my-3 text-zinc-400">
      <summary className={cn(WORKFLOW_CADENCE, "flex w-fit cursor-pointer list-none items-center gap-2.5 rounded hover:text-zinc-100 focus-visible:outline-2")}>
        {Array.from(recipients, ([id, name]) => <SubagentMark key={id} name={name} size={16} />)}
        {reports.length === 1 ? "1 message sent" : `${reports.length} messages sent`}
        <ChevronRight aria-hidden size={14} className="group-open/updates:rotate-90" />
      </summary>
      <ol aria-label="Sent messages" className={cn(WORKFLOW_RAIL, "mt-1 space-y-1")}>
        {reports.map(report => (
          <li key={report.id} className={cn(WORKFLOW_CADENCE, "flex items-center gap-2.5")}
            title={report.createdAt ? new Date(report.createdAt).toLocaleString() : undefined}>
            <MessageCircle size={16} className="shrink-0" aria-hidden /> Sent message to {report.name}
          </li>
        ))}
      </ol>
    </details>
  );
}
