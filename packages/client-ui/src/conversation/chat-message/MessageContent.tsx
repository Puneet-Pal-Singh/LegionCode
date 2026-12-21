import { memo, type ReactNode } from "react";
import { observeReplyText } from "../firstReplyTiming.js";
import { DeferredMarkdown } from "../../DeferredMarkdown.js";
import { cn } from "../../classnames.js";
import {
  shortenTextMentions,
  visitMarkdownTextNodes,
} from "./markdownTransforms.js";

// Single paragraphs without Markdown, links or mentions can use the same
// paragraph markup without constructing a Markdown syntax tree.
const plainParagraph = /^\p{L}[\p{L}\p{M}\p{N} .,!?'"()‘’“”–—…。，？！-]*$/u;

function isPlainParagraph(text: string): boolean {
  return plainParagraph.test(text) && !text.endsWith(" ") && !/www\./i.test(text);
}

// Show the opening paragraph while a cold renderer loads the rich body.
// Avoid exposing raw link destinations or unprocessed file mentions.
function openingParagraph(text: string) {
  const end = text.indexOf("\n\n");
  if (end < 1) return null;
  const opening = text.slice(0, end);
  return isPlainParagraph(opening) ? <p>{opening}</p> : null;
}

export const MarkdownMessageContent = memo(function MarkdownMessageContent({
  content,
  isUser = false,
  isReply = false,
}: {
  content: string;
  isUser?: boolean;
  isReply?: boolean;
}) {
  return (
    <div
      ref={isReply ? observeReplyText : undefined}
      className={cn("lc-markdown", isUser && "lc-markdown-user")}
    >
      {isPlainParagraph(content) ? (
        <p>{content}</p>
      ) : <DeferredMarkdown
        preview={openingParagraph(content)}
        remarkPlugins={isUser ? [remarkShortenUserFileMentions] : undefined}
        disallowedElements={["img"]}
        components={{
          table: ({ node, ...props }) => {
            void node;
            return <div className="overflow-x-auto"><table {...props} /></div>;
          },
          a: ({ node, className, ...props }) => {
            void node;
            return (
              <a
                {...props}
                data-conversation-link={isUser ? undefined : ""}
                target="_blank"
                rel="noreferrer noopener"
                className={cn(
                  "underline decoration-dotted underline-offset-2 transition-colors",
                  isUser
                    ? "text-zinc-100 hover:text-white"
                    : "text-emerald-300 hover:text-emerald-200",
                  className,
                )}
              />
            );
          },
        }}
      >
        {content}
      </DeferredMarkdown>}
    </div>
  );
});

function remarkShortenUserFileMentions() {
  return (tree: unknown) => visitMarkdownTextNodes(tree, shortenTextMentions);
}

export function MessageContent({
  content,
  isUser,
}: {
  content: string;
  isUser: boolean;
}): ReactNode {
  if (!content) return null;
  return isUser ? (
    <div className="inline-block max-w-full rounded-2xl bg-[var(--lc-color-surface-elevated)] px-4 py-2.5 text-left leading-relaxed text-[var(--lc-color-text-primary)]">
      <MarkdownMessageContent content={content} isUser />
    </div>
  ) : (
    <div className="space-y-3">
      <MarkdownMessageContent content={content} isReply />
    </div>
  );
}
