import { memo } from "react";
import { ChevronRight, MessageCircle } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { MessageActions } from "../chat-message/MessageActions.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { OutputMessage } from "../StoredOutput.js";

// Child evidence supports normal Markdown and copy, but is never a root reply
// for artifact storage, export or first-response timing.
export const SubagentReply = memo(function SubagentReply({ text, at, truncated }: {
  text: string;
  at?: string;
  truncated?: boolean;
}) {
  const metadata = at ? { modeLabel: "", timeLabel: new Date(at).toLocaleTimeString() } : undefined;
  return (
    <article className="group mb-4 last:mb-0">
      <MarkdownMessageContent content={text} />
      {truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
      <OutputMessage.Provider value={undefined}>
        <MessageActions content={text} isUser={false} metadata={metadata} />
      </OutputMessage.Provider>
    </article>
  );
});

// Only show evidence that crossed the child boundary. A preview, a command
// or a message in the opposite direction is never a report to the parent.
export function ParentUpdates({ reports }: { reports: readonly { id: string; createdAt?: string }[] }) {
  if (!reports.length) return null;
  return (
    <details className="group/updates my-3 text-sm text-zinc-400">
      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-2 rounded hover:text-zinc-200 focus-visible:outline-2">
        <SubagentMark name="parent" size={16} />
        1 agent updated
        <ChevronRight aria-hidden size={14} className="group-open/updates:rotate-90" />
      </summary>
      <ol aria-label="Updates to parent" className="ml-2 border-l border-[var(--lc-color-border)] pl-4">
        {reports.map(report => (
          <li key={report.id} className="flex min-h-8 items-center gap-2"
            title={report.createdAt ? new Date(report.createdAt).toLocaleString() : undefined}>
            <MessageCircle size={15} aria-hidden /> Sent message to parent
          </li>
        ))}
      </ol>
    </details>
  );
}
