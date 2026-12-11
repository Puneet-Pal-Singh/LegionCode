import { Anchor } from "lucide-react";
import { useCallback, useState } from "react";
import { cn } from "../../classnames.js";
import type { HookInvocationAuditEvent } from "@legioncode/sdk";
import type { ChatMessageMetadata } from "./types.js";

export function MessageActions({
  content,
  metadata,
  isUser,
  hookAudits = [],
  onEdit,
}: {
  content: string;
  metadata?: ChatMessageMetadata;
  isUser: boolean;
  hookAudits?: readonly HookInvocationAuditEvent[];
  onEdit?: () => void;
}) {
  const metadataText = metadata
    ? isUser
      ? (metadata.timeLabel ?? "")
      : [metadata.modeLabel, metadata.modelLabel, metadata.timeLabel]
          .filter((value): value is string => Boolean(value?.trim()))
          .join(" · ")
    : "";
  if (isUser && !metadataText && !onEdit) return null;
  return (
    <MessageActionRow
      content={content}
      metadataText={metadataText}
      isUser={isUser}
      hookAudits={hookAudits}
      onEdit={onEdit}
    />
  );
}

function MessageActionRow({
  content,
  metadataText,
  isUser,
  hookAudits,
  onEdit,
}: {
  content: string;
  metadataText: string;
  isUser: boolean;
  hookAudits: readonly HookInvocationAuditEvent[];
  onEdit?: () => void;
}) {
  const canCopy = content.length > 0;
  const handleCopy = useCallback(async () => {
    if (!canCopy || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(content);
    } catch (error) {
      console.warn("[chat/message] Failed to copy message", error);
    }
  }, [canCopy, content]);
  return (
    <div
      className={cn(
        "mt-2 flex items-center gap-2 text-xs text-zinc-500",
        isUser ? "justify-end" : "justify-start",
      )}
    >
      {!isUser && canCopy && <CopyButton onCopy={handleCopy} />}
      {!isUser && hookAudits.length > 0 ? (
        <HookAuditAction audits={hookAudits} />
      ) : null}
      {isUser && onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          aria-label="Edit prompt"
        >
          Edit
        </button>
      ) : null}
      {metadataText ? (
        <span
          className={cn(
            "transition-opacity duration-150",
            !isUser &&
              "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
          )}
        >
          {metadataText}
        </span>
      ) : null}
      {isUser && canCopy && <CopyButton onCopy={handleCopy} />}
    </div>
  );
}

export function HookAuditAction({
  audits,
}: {
  audits: readonly HookInvocationAuditEvent[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  const failures = audits.filter(({ invocation }) => invocation.errorCode !== null).length;
  return (
    <span
      className="relative"
      onKeyDown={event => { if (event.key === "Escape") setIsOpen(false); }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <button
        type="button"
        onClick={() => setIsOpen(value => !value)}
        className={cn(
          "inline-flex items-center gap-1.5 rounded p-1 text-xs transition hover:bg-zinc-800 hover:text-zinc-200",
          failures ? "text-amber-400" : isOpen ? "bg-zinc-800 text-zinc-200" : "text-zinc-500",
        )}
        aria-label={failures ? `View hook activity, ${failures} unsuccessful` : "View hook activity"}
        aria-expanded={isOpen}
      >
        <Anchor size={14} aria-hidden="true" />
        Hook activity
      </button>
      {isOpen && (
        <span
          role="region"
          aria-label="Hook activity"
          tabIndex={0}
          className="ui-surface-popover absolute bottom-8 left-0 z-40 block max-h-72 w-80 max-w-[72vw] overflow-y-auto overscroll-contain p-3 text-left text-xs text-zinc-200"
        >
          <span className="block pb-1 text-sm font-medium">Hook activity · {audits.length}</span>
          <span className="block divide-y divide-zinc-700/60">
            {audits.map(({ invocation, metadata }) => (
              <span key={invocation.invocationId} className="block space-y-1 py-2 last:pb-0">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words font-medium">
                    {invocation.displayName ?? invocation.handlerId}
                  </span>
                  <span className={cn("shrink-0", invocation.errorCode ? "text-amber-300" : "text-zinc-400")}>
                    Hook {formatHookStatus(invocation.status)}
                    {metadata.durationMs !== null && ` · ${metadata.durationMs} ms`}
                  </span>
                </span>
                <span className="block break-words text-zinc-400">
                  {formatHookEventName(invocation.eventName)}
                  {invocation.toolName && <code> · {invocation.toolName}</code>}
                  {invocation.observedStatus && ` · ${formatHookStatus(invocation.observedStatus)}`}
                </span>
                {invocation.errorMessage && (
                  <span className="block break-words text-amber-300">{invocation.errorMessage}</span>
                )}
              </span>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}

function formatHookEventName(eventName: string): string {
  return eventName.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function formatHookStatus(status: string): string {
  return status.replaceAll("_", " ");
}

function CopyButton({ onCopy }: { onCopy: () => Promise<void> }) {
  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      className="rounded p-1 text-zinc-500 hover:text-zinc-300"
      aria-label="Copy message"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    </button>
  );
}
