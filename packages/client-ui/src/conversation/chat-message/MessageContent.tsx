import { isSetupPrompt } from "@legioncode/sdk/cloud-skills";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { collectReplyDocuments, replyDocuments } from "./replyDocuments.js";
import { DocumentCards } from "./DocumentCards.js";
import { replyBlock } from "./ReplyArtifact.js";
import { memo, useMemo, type ReactNode } from "react";
import { observeReplyText } from "../firstReplyTiming.js";
import { SetupPrompt } from "../../workspace/SetupVerification.js";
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
  final = false,
  onArtifactOpen,
}: {
  content: string;
  isUser?: boolean;
  final?: boolean;
  isReply?: boolean;
  onArtifactOpen?: ArtifactOpenHandler;
}) {
  const pre = useMemo(() => replyBlock(onArtifactOpen), [onArtifactOpen]);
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
        rehypePlugins={final && isReply && !isUser ? [collectReplyDocuments] : undefined}
        disallowedElements={["img"]}
        components={{
          ...(!isUser && isReply ? { pre } : {}),
          section: ({ node, ...props }) => {
            const documents = replyDocuments(node);
            return documents ? <DocumentCards documents={documents} open={onArtifactOpen} /> : <section {...props} />;
          },
          table: ({ node, ...props }) => {
            void node;
            return <div className="overflow-x-auto"><table {...props} /></div>;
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
  final,
  onArtifactOpen,
}: {
  onArtifactOpen?: ArtifactOpenHandler;
  content: string;
  isUser: boolean;
  final?: boolean;
}): ReactNode {
  if (!content) return null;
  return isUser ? (
    <div className="inline-block max-w-full rounded-2xl bg-[var(--lc-color-surface-elevated)] px-4 py-2.5 text-left leading-relaxed text-[var(--lc-color-text-primary)]">
      {isSetupPrompt(content) ?
        <SetupPrompt content={content}><MarkdownMessageContent content={content} isUser /></SetupPrompt> :
        <MarkdownMessageContent content={content} isUser />}
    </div>
  ) : (
    <div className="space-y-3">
      <MarkdownMessageContent content={content} isReply final={final} onArtifactOpen={onArtifactOpen} />
    </div>
  );
}
