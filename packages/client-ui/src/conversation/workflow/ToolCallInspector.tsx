import { integrationOutput, redactIntegrationValue, type integrationInvocation, type WorkflowItem } from "@legioncode/sdk";
import { Check, CodeXml, Copy, Paperclip } from "lucide-react";
import { useMemo, useState } from "react";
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

type Invocation = NonNullable<ReturnType<typeof integrationInvocation>>;

function toolJson(item: WorkflowItem, invocation: Invocation, output: ReturnType<typeof integrationOutput>) {
  const duration = item.completedAt ? Date.parse(item.completedAt) - Date.parse(item.startedAt) : NaN;
  const call = {
    callId: item.toolCallId,
    itemId: item.itemId,
    invocation,
    durationMs: duration >= 0 ? duration : undefined,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    result: {
      status: item.status,
      ...output,
      sources: item.webSearchResults,
      truncated: item.outputTruncated || undefined,
    },
  };
  const compact = JSON.stringify(call, redactIntegrationValue);
  if (compact.length > 48_000 || (compact.match(/[[{]/gu)?.length ?? 0) > 256) return compact;
  return JSON.stringify(call, redactIntegrationValue, 2);
}

export function ToolCallInspector({ item, invocation }: { item: WorkflowItem; invocation: Invocation }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"Copied" | "Copy failed" | "">("");
  const output = useMemo(() => integrationOutput(item), [item]);
  const json = open ? toolJson(item, invocation, output) : "";
  const failed = item.status === "failed";
  const text = output.content.map(block => "text" in block ? block.text : `[${block.type} omitted]`).join("\n\n");
  const structured = output.structuredContent == null ? null : JSON.stringify(output.structuredContent);
  const duplicate = structured && (text.trim() === structured ||
    (structured.length <= 16_000 && (structured.match(/[[{]/gu)?.length ?? 0) < 128 &&
      text.trim() === JSON.stringify(output.structuredContent, null, 2)));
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
    {!item.webSearchResults && <>
      {text && !duplicate && <ToolResult content={text} failed={failed} />}
      {structured && <ToolResult content={structured} failed={failed} />}
      {!text && !structured && <p className="my-2 text-xs text-zinc-400">Tool returned no content</p>}
    </>}
    {item.outputTruncated && <span className="mr-2 text-xs text-zinc-400">Output truncated</span>}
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
