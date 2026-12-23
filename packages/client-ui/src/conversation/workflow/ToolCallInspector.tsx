import type { integrationInvocation, WorkflowItem } from "@legioncode/sdk";
import { Check, CodeXml, Copy, Paperclip } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ICON_BUTTON } from "../../actionStyles.js";
import { MarkdownLink } from "../../MarkdownLink.js";
import { ReviewDialogCloseButton, ReviewDialogFrame } from "../../workspace/ReviewDialogFrame.js";
import { ToolResult } from "./WorkflowToolDetails.js";

export function AttachedPullRequest({ attachment }: { attachment: { label: string; url: string } }) {
  return (
    <div className="my-2 flex min-w-0 items-center gap-2 text-[length:var(--lc-text-body)] text-zinc-400">
      <Paperclip size={15} aria-hidden="true" />
      <MarkdownLink href={attachment.url} className="truncate">{attachment.label}</MarkdownLink>
    </div>
  );
}

const sensitive = /password|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credentials?|headers/i;
function scrub(text: string) {
  return text.replace(/\b(?:gh[pousr]_|github_pat_|sk-)[a-z\d_-]+/gi, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s",]+/gi, "[redacted]")
    .replace(/(https?:\/\/)[^/\s]+@/gi, "$1[redacted]@")
    .replace(/((?:password|secret|token|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*)[^\n]+/gi, "$1[redacted]");
}

// Start with the bounded public projection. Never serialize the transport or the lifecycle envelope.
function recordedOutput(item: WorkflowItem) {
  const content = item.outputContent ?? item.outputSummary;
  if (!content) return null;
  if (!item.outputTruncated && /^\s*[[{]/u.test(content) && (content.match(/[[{]/gu)?.length ?? 0) <= 256) {
    try {
      return JSON.parse(content, (key, value: unknown) =>
        sensitive.test(key) ? "[redacted]" : typeof value === "string" ? scrub(value) : value);
    } catch { /* Plain text or an incomplete saved excerpt. */ }
  }
  return scrub(content);
}

type Invocation = NonNullable<ReturnType<typeof integrationInvocation>>;

function toolJson(item: WorkflowItem, invocation: Invocation) {
  const duration = item.completedAt ? Date.parse(item.completedAt) - Date.parse(item.startedAt) : NaN;
  const call = {
    callId: item.toolCallId,
    itemId: item.itemId,
    invocation,
    durationMs: duration >= 0 ? duration : undefined,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    result: { status: item.status, content: recordedOutput(item), truncated: item.outputTruncated || undefined },
  };
  const formatted = JSON.stringify(call, null, 2);
  return formatted.length > 48_000 ? JSON.stringify(call) : formatted;
}

export function ToolCallInspector({ item, invocation }: { item: WorkflowItem; invocation: Invocation }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"Copied" | "Copy failed" | "">("");
  const json = open ? toolJson(item, invocation) : "";
  const close = () => setOpen(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      setCopied("Copied");
    } catch {
      setCopied("Copy failed");
    }
  }
  return <>
    <button type="button" className={ICON_BUTTON} aria-label="Show raw tool call output"
      title="Show raw tool call output" aria-haspopup="dialog" onClick={() => { setCopied(""); setOpen(true); }}>
      <CodeXml size={15} />
    </button>
    {open && createPortal(
      <ReviewDialogFrame isOpen compact onClose={close} closeLabel="Close tool output">
        {({ titleId, closeButtonRef }) => <>
          <header className="flex items-center gap-2 px-5 pt-4">
            <h2 id={titleId} className="min-w-0 flex-1 truncate font-medium text-zinc-100">
              Raw {invocation.server && invocation.server + "."}{invocation.tool} tool call output
            </h2>
            <span aria-live="polite" className="text-xs text-zinc-400">{copied}</span>
            <button type="button" onClick={copy} className={ICON_BUTTON} aria-label="Copy JSON" title="Copy JSON">
              {copied === "Copied" ? <Check size={16} /> : <Copy size={16} />}
            </button>
            <ReviewDialogCloseButton buttonRef={closeButtonRef} onClose={close} label="Close tool output" />
          </header>
          <div className="flex min-h-0 flex-col px-5 pb-3">
            <ToolResult content={json} inspector />
          </div>
        </>}
      </ReviewDialogFrame>, document.body)}
  </>;
}
