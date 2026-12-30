import { personalNames } from "@legioncode/sdk/cloud-skills";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ThreadInputQueuePanel, updateComposerPreferences, useChatImagePreviews,
  useComposerPreferences, useThreadInputQueue, type ComposerDelivery,
} from "@legioncode/client-ui";
import {
  createChatThreadInputConfiguration, createConversationInputCommands, readChatImage,
  type AppServerClient, type LocalTurnConfiguration, type LocalTurnStartParams,
  type ThreadInputQueueSnapshot,
} from "@legioncode/sdk";
import { ModelIdSchema, type Thread, type TurnId } from "@repo/platform-protocol";
import type { useDesktopConversation } from "./useDesktopConversation";

interface Options {
  client: AppServerClient;
  thread: Thread;
  conversation: ReturnType<typeof useDesktopConversation>;
  enabled: boolean;
  editable: boolean;
  openSideChat?: OpenSideChat;
}

export type OpenSideChat = (
  item: ThreadInputQueueSnapshot["items"][number],
  turnId: TurnId,
  refresh: () => Promise<unknown>,
) => Promise<void>;

/** Bind the shared inbox to the current grant's admitted turn. A queue receipt
 * can invalidate saved history, but only history selects the next turn. */
export function useDesktopThreadInputs({ client, thread, conversation, enabled, editable, openSideChat }: Options) {
  const preferences = useComposerPreferences();
  const commands = useMemo(() => createConversationInputCommands(), [client, thread.id, thread.workspaceId]);
  const admission = conversation.admissions.at(-1);
  const projection = conversation.activeProjection;
  const tailIdle = !conversation.hasNewerPages && !conversation.loading;
  const atTail = tailIdle && conversation.historyReady;
  const scope = enabled && admission ? {
    key: JSON.stringify([thread.workspaceId, thread.id]), workspaceId: thread.workspaceId, threadId: thread.id,
  } : null;
  const target = admission && conversation.executionActive && projection?.turnId === admission.turn.id &&
    projection.runtimeAttempt?.threadId === thread.id && projection.runtimeAttempt.runAttemptId === admission.runAttemptId
    ? { turnId: admission.turn.id, runAttemptId: admission.runAttemptId } : null;
  const allowed = Boolean(scope && editable && atTail && (target || projection?.terminal));
  const queue = useThreadInputQueue(scope, target, JSON.stringify([
    admission?.run.id, projection?.inputSequence, projection?.terminal?.eventId, atTail,
  ]), client, () => allowed);
  const previews = useQueuedPreviews(client, admission?.turn.id, queue.snapshot);
  const successor = queue.snapshot?.activeRunId ?? queue.snapshot?.latestStarted?.receipt.runId;
  const admitted = conversation.admissions.some((item) => item.run.id === successor);
  const reload = useRef(conversation.reload);
  reload.current = conversation.reload;
  // A failed reload clears historyReady. Allow the remaining read attempts
  // while keeping all queue mutations gated on a successful history read.
  const canReadSuccessor = tailIdle && (conversation.historyReady || conversation.historyError !== null);
  const recovery = useRef({ runId: successor, attempts: 0 });
  useEffect(() => {
    if (recovery.current.runId !== successor || admitted) {
      recovery.current = { runId: successor, attempts: 0 };
    }
    if (!successor || admitted || !canReadSuccessor || conversation.deliveryPending || conversation.interrupting) return;
    // A receipt can beat the history reader. Retry the read only, never the command.
    const delay = [0, 350, 1200][recovery.current.attempts];
    if (delay === undefined) return;
    const timer = window.setTimeout(() => {
      recovery.current.attempts += 1;
      reload.current();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [successor, admitted, canReadSuccessor, conversation.deliveryPending, conversation.interrupting]);

  async function submit(
    delivery: ComposerDelivery, text: string, configuration: LocalTurnConfiguration,
    provider: NonNullable<Awaited<ReturnType<AppServerClient["getProviderSelection"]>>>,
    images: LocalTurnStartParams["images"],
  ) {
    if (!allowed || !target || !admission) return false;
    // The strict inbox contract rejects turn-only keys even when their value
    // is undefined after a successful send or a cancelled context action.
    if (personalNames(text).length)
      throw new Error("Send personal skills in a new turn after the active turn finishes.");
    if (configuration.contextAction || configuration.mcpTools !== undefined)
      throw new Error("Send tool selections and context changes after the active turn finishes.");
    const captured = createChatThreadInputConfiguration({
      mode: configuration.mode,
      productMode: configuration.productMode,
      ...(configuration.reasoningEffort ? { reasoningEffort: configuration.reasoningEffort } : {}),
      providerId: provider.providerId,
      modelId: ModelIdSchema.parse(provider.modelId),
    });
    const content = { text, images: images ?? [] };
    const receipt = await commands.submitFollowUp(client, {
      scope: { ...target, threadId: thread.id, workspaceId: thread.workspaceId, sessionId: thread.id, runId: admission.run.id },
      fingerprint: JSON.stringify([target, delivery, content, delivery === "queue" ? captured : null]),
      configuration: captured, content, delivery,
    });
    void queue.refresh();
    if (receipt.status === "conflict") throw new Error(receipt.message);
    if (delivery === "queue") return receipt.status === "pending" || receipt.status === "started";
    if (!("targetTurnId" in receipt) || receipt.targetTurnId !== target.turnId ||
        receipt.targetRunAttemptId !== target.runAttemptId) throw new Error("The reply belongs to a different turn.");
    // Unconfirmed application still has a durable user message. The inbox
    // displays the warning and retains the original identity for review.
    return true;
  }

  return {
    canFollowUp: allowed && target !== null,
    submit,
    panel: scope && !conversation.hasNewerPages ? (
      <ThreadInputQueuePanel
        snapshot={queue.snapshot}
        active={Boolean(target)}
        mutationUnavailableReason={allowed ? undefined : "Wait for the current task status before changing messages."}
        error={queue.error ?? previews.error}
        onRetry={() => { previews.retry(); return queue.refresh(); }}
        resolveImageSource={previews.resolve}
        resolveImageSourceId={previews.sourceId}
        onUpdate={queue.update}
        onUseSelectedModel={async (item) => {
          const selection = await client.getProviderSelection();
          if (!selection) throw new Error("Select a provider and model before updating this message.");
          const grant = await client.getWorkspaceGrant();
          if (grant?.readiness !== "ready" || grant.workspaceId !== thread.workspaceId)
            throw new Error("Reopen this project before updating the selected model.");
          const visible = await client.getLocalModelVisibility({ workspaceId: grant.workspaceId, grantedAt: grant.grantedAt });
          if (visible[selection.providerId]?.includes(selection.modelId) === false)
            throw new Error("Choose a visible model before updating this message.");
          const { mode, productMode } = item.configuration;
          return queue.update(item.itemId, item.version, item.text, {
            mode, productMode, providerId: selection.providerId, modelId: ModelIdSchema.parse(selection.modelId),
          });
        }}
        onRemove={queue.remove}
        onOpenSideChat={openSideChat && admission ? (item) =>
          openSideChat(item, admission.turn.id, queue.refresh) : undefined}
        onSteer={target ? queue.steer : undefined}
        onStart={projection?.terminal ? queue.start : undefined}
        queuingEnabled={preferences.followUpBehavior === "queue"}
        onQueuingChange={(queue) => updateComposerPreferences({ followUpBehavior: queue ? "queue" : "steer" })}
      />
    ) : null,
  };
}

function useQueuedPreviews(client: AppServerClient, turnId: TurnId | undefined, snapshot: ThreadInputQueueSnapshot | null) {
  const sources = useMemo(() => !turnId ? [] : (snapshot?.items ?? []).flatMap((item) => {
    if (item.delivery !== "queue" || item.state !== "pending") return [];
    return item.mediaRefs.map((reference) => ({
      token: `queued:${item.itemId}:${reference.attachmentId}`, turnId, queuedItemId: item.itemId, reference,
    }));
  }), [turnId, snapshot]);
  const readOriginal = useCallback((source: typeof sources[number], options: { signal: AbortSignal }) =>
    readChatImage(client, { turnId: source.turnId, queuedItemId: source.queuedItemId, reference: source.reference }, options), [client]);
  const previews = useChatImagePreviews({ sources, readOriginal });
  const sourceId = (id: string) => sources.find((source) => source.reference.attachmentId === id)?.token;
  return { ...previews, sourceId, resolve: (id: string) => previews.resolveSource(sourceId(id) ?? "") };
}
