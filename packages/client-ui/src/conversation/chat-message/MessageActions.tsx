import { Anchor, Pencil } from "lucide-react";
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
  if (isUser && !content && !metadataText && !onEdit) return null;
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
        isUser
          ? "justify-end opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
          : "justify-start",
      )}
    >
      {!isUser && canCopy && <CopyButton onCopy={handleCopy} />}
      {!isUser && hookAudits.length > 0 ? (
        <HookAuditAction audits={hookAudits} />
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
      {isUser && onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-100 focus-visible:text-zinc-100"
          aria-label="Edit prompt"
          title="Edit prompt"
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function HookAuditAction({
  audits,
}: {
  audits: readonly HookInvocationAuditEvent[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((value) => !value)}
        className={cn(
          "rounded p-1 transition hover:bg-zinc-800 hover:text-zinc-200",
          isOpen ? "bg-zinc-800 text-zinc-200" : "text-zinc-500",
        )}
        aria-label="View hook activity"
        aria-expanded={isOpen}
      >
        <Anchor size={14} aria-hidden="true" />
      </button>
      {isOpen ? (
        <span className="ui-surface-popover absolute bottom-8 left-0 z-40 block min-w-64 p-3 text-left text-sm text-zinc-200">
          <span className="mb-2 block font-medium">Hooks</span>
          <span className="space-y-1.5">
            {audits.map((audit) => (
              <span
                key={audit.invocation.invocationId}
                className="flex items-center justify-between gap-5"
              >
                <span className="text-zinc-200">
                  {formatHookEventName(audit.invocation.eventName)}
                </span>
                <span className="capitalize text-zinc-500">
                  {audit.invocation.source} ·{" "}
                  {formatHookStatus(audit.invocation.status)}
                </span>
              </span>
            ))}
          </span>
        </span>
      ) : null}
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
      title="Copy message"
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
