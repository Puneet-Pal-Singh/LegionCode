import { memo } from "react";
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
