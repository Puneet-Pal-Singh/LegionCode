import { useLayoutEffect, useRef, useState } from "react";
import {
  Image as ImageIcon,
  Play,
  Trash2,
} from "lucide-react";
import type {
  ThreadInputQueueSnapshot,
  ThreadInputReceipt,
} from "@legioncode/sdk";

import { QueueIcon, QueueSteerButton, queueButton } from "./QueueControls.js";
import { QueueActionsMenu } from "./QueueActionsMenu.js";

interface ThreadInputQueuePanelProps {
  snapshot: ThreadInputQueueSnapshot | null;
  error: string | null;
  onUseSelectedModel?: (item: ThreadInputQueueSnapshot["items"][number]) => Promise<ThreadInputReceipt | null>;
  onOpenSideChat?: (item: ThreadInputQueueSnapshot["items"][number]) => Promise<void>;
  onRetry?: () => void | Promise<unknown>;
  mutationUnavailableReason?: string;
  isMutationAllowed?: () => boolean;
  active: boolean;
  queuingEnabled: boolean;
  onQueuingChange: (enabled: boolean) => void;
  onUpdate: (
    itemId: string,
    version: number,
    text: string,
  ) => Promise<ThreadInputReceipt | null>;
  onRemove: (
    itemId: string,
    version: number,
  ) => Promise<ThreadInputReceipt | null>;
  onSteer?: (
    itemId: string,
    version: number,
  ) => Promise<ThreadInputReceipt | null>;
  onStart?: (
    itemId: string,
    version: number,
    revision: number,
  ) => Promise<ThreadInputReceipt | null>;
  resolveImageSource?: (attachmentId: string) => string | undefined;
  resolveImageSourceId?: (attachmentId: string) => string | undefined;
}

type QueueActionKind = "save" | "model" | "remove" | "steer" | "start" | "side" | "retry";
type PendingAction = { scope: string | null; itemId: string | null; kind: QueueActionKind };
type QueueEdit = { scope: string; itemId: string; version: number; draft: string };
const ACTION_LABELS: Record<QueueActionKind, string> = {
  side: "Opening side chat…", model: "Updating saved model…",
  save: "Saving queued message…", remove: "Removing queued message…",
  steer: "Sending steering input…", start: "Starting queued message…", retry: "Refreshing queue…",
};

export function ThreadInputQueuePanel(props: ThreadInputQueuePanelProps) {
  const mutationReason = useRef(props.mutationUnavailableReason);
  mutationReason.current = props.mutationUnavailableReason;
  const scope = props.snapshot ? JSON.stringify([props.snapshot.workspaceId, props.snapshot.threadId]) : null;
  const scopeRef = useRef(scope);
  const mounted = useRef(false);
  const pendingRef = useRef<PendingAction | null>(null);
  const [pendingState, setPending] = useState<PendingAction | null>(null);
  const [editState, setEdit] = useState<QueueEdit | null>(null);
  const editRef = useRef<QueueEdit | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement>(null);
  const [localError, setLocalError] = useState<{ scope: string | null; message: string } | null>(null);
  const pending = pendingState?.scope === scope ? pendingState : null;
  const mutationsDisabled = Boolean(pending || props.mutationUnavailableReason);
  const editing = editState?.scope === scope ? editState : null;
  const editingItemId = editing?.itemId;
  const error = props.error ?? (localError?.scope === scope ? localError.message : null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    pendingRef.current = null;
    editRef.current = null;
    setPending(null);
    setEdit(null);
    setLocalError(null);
  }, [scope]);
  useLayoutEffect(() => { if (editingItemId) editInputRef.current?.focus(); }, [scope, editingItemId]);
  async function runAction<T>(kind: QueueActionKind, itemId: string | null, action: () => Promise<T>, settle?: (result: T) => void) {
    if (!mounted.current || scopeRef.current !== scope || pendingRef.current ||
        (kind !== "retry" && (mutationReason.current || props.isMutationAllowed?.() === false))) return;
    const request = { scope, itemId, kind };
    pendingRef.current = request;
    setPending(request);
    setLocalError(null);
    const current = () => mounted.current && scopeRef.current === scope && pendingRef.current === request;
    try {
      const result = await action();
      if (current()) settle?.(result);
    } catch (error) {
      if (current() && (kind === "side" || kind === "model")) {
        setLocalError({ scope, message: error instanceof Error ? error.message : "Could not complete this queue action." });
      } else if (current()) setLocalError({ scope, message: "Queue action could not be confirmed. Refresh the queue before retrying." });
    } finally {
      if (current()) { pendingRef.current = null; setPending(null); }
    }
  }
  const mutate = (kind: Exclude<QueueActionKind, "retry" | "side">, itemId: string, action: () => Promise<ThreadInputReceipt | null>, settle?: (receipt: ThreadInputReceipt) => void) =>
    runAction(kind, itemId, action, (receipt) => {
      if (!receipt || receipt.status === "unconfirmed")
        setLocalError({ scope, message: "Input delivery could not be confirmed. Refresh the queue before retrying." });
      else if (receipt.status === "conflict") setLocalError({ scope, message: receipt.message });
      else settle?.(receipt);
    });
  const modelMismatch = props.snapshot?.paused && props.snapshot.pauseReason === "local_provider_selection_changed";
  const items =
    props.snapshot?.items.filter(
      (item) =>
        ((item.delivery === "queue" || !item.receipt) &&
          (item.state === "pending" || item.state === "consuming")) ||
        item.receipt?.status === "unconfirmed" || item.receipt?.status === "conflict",
    ) ?? [];
  const queuedCount = items.filter(
    (item) => item.delivery === "queue" && item.state === "pending",
  ).length;
  if (!props.snapshot && !error && !pending) {
    return null;
  }
  if (
    props.snapshot &&
    items.length === 0 &&
    !error && !pending && !editing
  ) {
    return null;
  }

  return (
    <div className="lc-queue relative mx-auto w-full max-w-4xl">
      <section className="lc-queue-strip" title={props.mutationUnavailableReason}
        aria-busy={Boolean(pending)}
        aria-label={`Queued follow-ups${queuedCount ? ` (${queuedCount})` : ""}`}>
      {props.snapshot?.paused && queuedCount > 0 ? (
        <p role="status" className="px-1 pt-2 text-[12px] text-amber-200">
          {modelMismatch
            ? "Queue paused. Switch back to the saved model or choose “Use selected model” from the message menu, then press Start."
            : "Queue paused. Start a message when you’re ready."}
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="flex items-center gap-2 px-1 py-1 text-[11px] text-rose-300">
          <p className="min-w-0 flex-1">{error}</p>
          {props.onRetry ? (
            <button type="button" disabled={Boolean(pending)} className="shrink-0 rounded-md px-2 py-1 text-zinc-300 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400 disabled:cursor-wait disabled:opacity-50" onClick={() => void runAction("retry", null, () => Promise.resolve(props.onRetry?.()))}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
      {pending ? <p role="status" className="sr-only">{ACTION_LABELS[pending.kind]}</p> : null}
      <ol className="max-h-[min(28vh,10rem)] space-y-0 overflow-y-auto overscroll-contain">
        {items.map((item) => {
          const image = item.mediaRefs[0];
          const imageSource = image
            ? props.resolveImageSource?.(image.attachmentId)
            : undefined;
          const canEditOrRemove =
            item.state === "pending" && item.delivery === "queue";
          const editVersionChanged =
            editing?.itemId === item.itemId && editing.version !== item.version;
          const status =
            item.receipt?.status === "conflict" ? item.receipt.message : item.receipt?.status === "unconfirmed"
              ? "Input delivery could not be confirmed."
              : item.delivery === "steer"
                ? props.snapshot?.paused ? "Delivery uncertain. Refresh to check this message." : "Sending…"
                : item.state === "consuming" ? "Starting…"
                : modelMismatch && item.configuration.modelId
                  ? `Saved model · ${item.configuration.providerId} / ${item.configuration.modelId}` : null;
          const canSave = canEditOrRemove && !editVersionChanged && !mutationsDisabled &&
            Boolean(editing?.draft.trim() || item.mediaRefs.length);
          const cancelEdit = () => {
            editRef.current = null;
            setEdit(null);
          };
          const saveEdit = () => {
            const captured = editRef.current;
            if (!canSave || !captured || captured !== editing || captured.itemId !== item.itemId) return;
            void mutate("save", item.itemId, () => props.onUpdate(item.itemId, captured.version, captured.draft), (receipt) => {
              if (receipt.status === "pending" && receipt.itemId === captured.itemId &&
                  receipt.version > captured.version && editRef.current === captured) cancelEdit();
            });
          };
          return (
            <li
              key={item.itemId}
              aria-busy={pending?.itemId === item.itemId}
              className="relative flex min-h-[44px] min-w-0 items-center gap-[8px] px-1 py-1.5"
            >
              {editing?.itemId === item.itemId ? (
                <div className="flex min-w-0 flex-1 flex-col gap-2 py-1">
                  {editVersionChanged && canEditOrRemove ? (
                    <div role="status" className="w-full rounded-lg border border-amber-400/20 bg-amber-400/5 p-2 text-xs text-amber-100">
                      <p>This queued message changed. Review the latest text before saving your draft.</p>
                      <p className="my-2 max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-zinc-300">{item.text || image?.name || "Image follow-up"}</p>
                      <button
                        type="button"
                        disabled={mutationsDisabled}
                        className="rounded-md px-2 py-1 text-amber-100 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-1 focus-visible:outline-amber-200 disabled:opacity-50"
                        onClick={() => {
                          if (pendingRef.current || editRef.current !== editing) return;
                          const next = { ...editing, version: item.version };
                          editRef.current = next;
                          setEdit(next);
                          editInputRef.current?.focus();
                        }}
                      >
                        Keep my draft
                      </button>
                    </div>
                  ) : !canEditOrRemove ? (
                    <p role="status" className="text-xs text-zinc-400">This message is no longer editable. You can copy your draft below.</p>
                  ) : null}
                  <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
                    <QueueIcon />
                    <textarea
                      ref={editInputRef}
                      aria-label="Edit queued follow-up"
                      readOnly={mutationsDisabled || !canEditOrRemove}
                      className="ui-input min-h-9 min-w-0 flex-1 resize-y p-2 text-sm outline-none"
                      value={editing.draft}
                      maxLength={100000}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (pendingRef.current?.kind === "save") return;
                        if (event.key === "Escape") cancelEdit();
                        else if (!event.repeat) saveEdit();
                      }}
                      onChange={(event) => {
                        if (pendingRef.current || editRef.current !== editing) return;
                        const next = { ...editing, draft: event.target.value };
                        editRef.current = next;
                        setEdit(next);
                      }}
                    />
                    <button
                      type="button"
                      className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400"
                      disabled={pending?.kind === "save"}
                      onClick={cancelEdit}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!canSave}
                      className="shrink-0 rounded-lg bg-zinc-700 px-2.5 py-1.5 text-xs text-white hover:bg-zinc-600 focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-300 disabled:cursor-wait disabled:opacity-50"
                      onClick={saveEdit}
                    >
                      Save
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <span className="text-[var(--lc-color-text-tertiary)]"><QueueIcon /></span>
                  {image ? (
                    imageSource ? (
                      <img
                        data-chat-image-source={props.resolveImageSourceId?.(image.attachmentId)}
                        src={imageSource}
                        alt={image.name}
                        className="size-[28px] shrink-0 rounded-md border border-zinc-700/80 object-cover"
                      />
                    ) : (
                      <span
                        data-chat-image-source={props.resolveImageSourceId?.(image.attachmentId)}
                        aria-label={`Image attachment: ${image.name}`}
                        role="img"
                        className="flex size-[28px] shrink-0 items-center justify-center rounded-md border border-zinc-700/80 bg-zinc-900 text-zinc-500"
                      >
                        <ImageIcon size={15} aria-hidden="true" />
                      </span>
                    )
                  ) : null}
                  <div className="min-w-0 flex-1 py-0.5">
                    <p
                      className="truncate text-base leading-5"
                      title={item.text || image?.name || "Image follow-up"}
                    >
                      {item.text || image?.name || "Image follow-up"}
                    </p>
                    {status || item.mediaRefs.length > 1 ? (
                      <p className="truncate text-[10px] leading-4 text-zinc-400">
                        {status ?? `${item.mediaRefs.length} images attached`}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-[3px]">
                    {props.active && canEditOrRemove && props.onSteer ? (
                      <QueueSteerButton
                        disabled={mutationsDisabled}
                        onSteer={() => void mutate("steer", item.itemId, () => props.onSteer!(item.itemId, item.version))}
                      />
                    ) : !props.active && canEditOrRemove && props.onStart ? (
                      <button
                        type="button"
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-full px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400 disabled:cursor-wait disabled:opacity-50 sm:px-3"
                        disabled={!props.snapshot || mutationsDisabled}
                        onClick={() =>
                          void mutate("start", item.itemId, () => props.onStart!(
                            item.itemId,
                            item.version,
                            props.snapshot!.revision,
                          ))
                        }
                      >
                        <Play size={14} aria-hidden="true" />
                        <span>Start</span>
                      </button>
                    ) : null}
                    {canEditOrRemove ? (
                      <>
                        <button
                          type="button"
                          disabled={mutationsDisabled}
                          className={queueButton}
                          aria-label="Remove queued message"
                          title="Remove queued message"
                          onClick={() =>
                            void mutate("remove", item.itemId, () => props.onRemove(item.itemId, item.version))
                          }
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                        <QueueActionsMenu
                          disabled={mutationsDisabled}
                          queuingEnabled={props.queuingEnabled}
                          onUseSelectedModel={modelMismatch && props.onUseSelectedModel ? () =>
                            void mutate("model", item.itemId, () => props.onUseSelectedModel!(item)) : undefined}
                          onOpenSideChat={props.onOpenSideChat ? () =>
                            void runAction("side", item.itemId, () => props.onOpenSideChat!(item)) : undefined}
                          editDisabled={Boolean(editing)}
                          onEdit={() => {
                            if (editRef.current || !scope || scopeRef.current !== scope || pendingRef.current) return;
                            const next = { scope, itemId: item.itemId, version: item.version, draft: item.text };
                            editRef.current = next;
                            setEdit(next);
                          }}
                          onQueuingChange={props.onQueuingChange}
                        />
                      </>
                    ) : null}
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {editing && !items.some((item) => item.itemId === editing.itemId) ? (
        <div className="space-y-2 px-1 py-2">
          <p role="status" className="text-xs text-zinc-400">This message is no longer in the queue. Copy your draft before closing.</p>
          <textarea
            aria-label="Draft from a message no longer in the queue"
            readOnly
            value={editing.draft}
            className="min-h-16 w-full resize-y rounded-lg border border-zinc-700 bg-zinc-900/80 p-2 text-xs text-zinc-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400"
          />
          <button type="button" className="rounded-md px-2 py-1 text-xs text-zinc-300 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400" onClick={() => {
            editRef.current = null;
            setEdit(null);
          }}>
            Close draft
          </button>
        </div>
      ) : null}
      </section>
    </div>
  );
}
