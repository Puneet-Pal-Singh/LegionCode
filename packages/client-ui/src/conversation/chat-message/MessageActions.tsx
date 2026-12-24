import { Pencil } from "lucide-react";
import { useCallback } from "react";
import { HookAuditAction } from "./HookStats.js";
import { StoredOutput } from "../StoredOutput.js";
import { cn } from "../../classnames.js";
import type { HookInvocationAuditEvent } from "@legioncode/sdk";
import type { ChatMessageMetadata } from "./types.js";

export { HookAuditAction };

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
      : [metadata.modelLabel, metadata.timeLabel]
          .filter((value): value is string => Boolean(value?.trim()))
          .join(" · ")
    : "";
  if (isUser && !metadataText && !onEdit && !content) return null;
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
        "mt-2 flex items-center gap-2 text-[length:var(--lc-text-meta)] text-zinc-400",
        isUser
          ? "justify-end transition-opacity [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          : "justify-start",
      )}
    >
      {!isUser && canCopy && <CopyButton onCopy={handleCopy} />}
      {!isUser && canCopy && <StoredOutput name="Reply.md" kind="export" content={content} automatic={false} />}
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
          <Pencil size={14} aria-hidden="true" />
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
