import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import {
  ChatErrorNotice, ThreadInputQueuePanel, updateComposerPreferences,
  captureHostedNativeDraft, readDevicePreferences, useComposerPreferences, useThreadInputQueue, type HostedNativeDraft,
} from "@legioncode/client-ui";
import { canResumeConversationTurn, sameConversationScope, createChatThreadInputConfiguration, createConversationInputCommands, hasSubmissionReceipt, type AppServerClient, type ConversationScope } from "@legioncode/sdk";
import type { HostedSession, ThreadInputConfiguration } from "@repo/platform-protocol";
import type { BYOKResolution } from "@repo/shared-types";
import type { DesktopHostedConversationController } from "./DesktopHostedConversation";
import { useDesktopHostedImagePreviews } from "./useDesktopHostedImagePreviews";

type Delivery = "queue" | "steer";
type CapturedInput = {
  readonly fingerprint: string;
  readonly draft: HostedNativeDraft;
  readonly scope: ConversationScope;
  readonly delivery: Delivery;
  readonly configuration: ThreadInputConfiguration;
  readonly client: AppServerClient;
  readonly onAcceptedDraft: (draft: HostedNativeDraft) => void;
};
type PendingInput = { readonly capture: CapturedInput; readonly state: "sending" | "uncertain" };
function createCommandOwner() {
  const listeners = new Set<() => void>();
  return {
    resumeIntent: null as { target: string; configuration: ThreadInputConfiguration } | null,
    resume: null as { scope: ConversationScope; state: "sending" | "accepted" } | null,
    commands: createConversationInputCommands(), pending: null as PendingInput | null,
    operation: null as Promise<boolean> | null, error: null as string | null, revision: 0,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    notify() { this.revision += 1; for (const listener of listeners) listener(); },
  };
}
/** Volatile UI command custody only; the server remains the input/persistence authority. */
export function createDesktopHostedInputQueueCustody() {
  const owners = new Map<string, ReturnType<typeof createCommandOwner>>();
  return {
    active: true,
    forBinding(key: string) {
      let owner = owners.get(key);
      if (!owner) { owner = createCommandOwner(); owners.set(key, owner); }
      return owner;
    },
  };
}
export type DesktopHostedInputQueueCustody = ReturnType<typeof createDesktopHostedInputQueueCustody>;
/** Hold above the conditional conversation so navigation cannot replace an uncertain input ID. */
export function useDesktopHostedInputQueueCustody(accountKey: string | null): DesktopHostedInputQueueCustody {
  const custody = useMemo(() => {
    const next = createDesktopHostedInputQueueCustody();
    next.active = accountKey !== null;
    return next;
  }, [accountKey]);
  useLayoutEffect(() => {
    custody.active = accountKey !== null;
    return () => { custody.active = false; };
  }, [custody, accountKey]);
  return custody;
}
export interface DesktopHostedInputQueueOptions {
  readonly custody: DesktopHostedInputQueueCustody;
  readonly client: AppServerClient;
  /** Account, generation, workspace and session identity; do not include the active run. */
  readonly bindingKey: string;
  readonly session: HostedSession;
  readonly controller: DesktopHostedConversationController | null;
  readonly active: boolean;
  readonly onAcceptedDraft: (draft: HostedNativeDraft) => void;
  readonly onSessionRefresh: () => void | Promise<unknown>;
}
export interface DesktopHostedInputQueueControls {
  readonly queuePanel: ReactNode;
  readonly pendingDelivery: boolean;
  readonly canFollowUp: boolean;
  readonly onFollowUpSubmit: (draft: HostedNativeDraft, selection: BYOKResolution, delivery: Delivery) => Promise<boolean>;
}

export function boundScope(controller: DesktopHostedConversationController | null, session: HostedSession): ConversationScope | null {
  const scope = controller?.scope;
  const context = controller?.workspaceContext;
  if (!scope || !context || scope.sessionId !== session.id || context.sessionId !== session.id ||
    (session.workspaceId !== null && scope.workspaceId !== session.workspaceId) ||
    (session.threadId !== null && scope.threadId !== session.threadId) ||
    (context.workspaceId !== null && scope.workspaceId !== context.workspaceId) ||
    (context.threadId !== null && scope.threadId !== context.threadId)) return null;
  return scope;
}
function admittedRunningScope(controller: DesktopHostedConversationController | null, session: HostedSession): ConversationScope | null {
  const scope = boundScope(controller, session);
  const projection = controller?.activeProjection;
  if (!scope || !controller?.isMutationAllowed() || !controller.historyReady || controller.loading || controller.isStopping || projection?.turnId !== scope.turnId ||
    projection.lastSequence <= 0 || projection.terminal) return null;
  if (controller.isSubmitting || controller.pendingDraft) {
    const pending = controller.pendingDraft;
    // A long-lived original HTTP response is not an admission receipt. Saved history is.
    if (!pending || !hasSubmissionReceipt(controller.canonicalMessages, pending.id, scope)) return null;
  }
  return scope;
}

/** Hosted SDK commands and shared queue presentation, without another submission or runtime owner. */
export function useDesktopHostedInputQueue(options: DesktopHostedInputQueueOptions): DesktopHostedInputQueueControls {
  const { custody, client, bindingKey, session, controller, active } = options;
  const preferences = useComposerPreferences();
  const owner = useMemo(() => custody.forBinding(JSON.stringify([bindingKey, session.id,
    session.workspaceId])), [custody, bindingKey, session.id, session.workspaceId]);
  useSyncExternalStore(owner.subscribe, () => owner.revision, () => owner.revision);
  const current = useRef({ owner, options });
  current.current = { owner, options };
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = () => custody.active && mounted.current && current.current.owner === owner;
  const canAct = () => isCurrent() && current.current.options.active && session.archivedAt === null &&
    current.current.options.controller?.isMutationAllowed() === true;
  const scope = controller?.scope ?? null;
  const matchingScope = boundScope(controller, session);
  const projection = controller?.activeProjection;
  const running = Boolean(admittedRunningScope(controller, session));
  const workspaceId = matchingScope?.workspaceId ?? session.workspaceId;
  const threadId = matchingScope?.threadId ?? session.threadId;
  const readScope = useMemo(() => workspaceId && threadId && session.archivedAt === null ? {
    key: JSON.stringify([bindingKey, session.id, workspaceId, threadId]),
    workspaceId, threadId,
  } : null, [bindingKey, session.id, workspaceId, threadId, session.archivedAt]);
  const target = useMemo(() => running && matchingScope ? {
    turnId: matchingScope.turnId, runAttemptId: matchingScope.runAttemptId,
  } : null, [running, matchingScope?.turnId, matchingScope?.runAttemptId]);
  const invalidation = JSON.stringify([scope?.turnId, scope?.runAttemptId, running,
    projection?.inputSequence, projection?.terminal?.state,
    session.activeRunId, session.latestRunId, controller?.recoveryRequired]);
  const queue = useThreadInputQueue(readScope, target, invalidation, client, canAct);
  const imageReferences = useMemo(() => queue.snapshot?.items.flatMap((item) => item.mediaRefs) ?? [], [queue.snapshot]);
  const imagePreviews = useDesktopHostedImagePreviews(client, session.id, { references: imageReferences });
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const refreshSession = () => {
    if (!isCurrent()) return;
    // Metadata recovery is read-only; it never resubmits the queued prompt.
    void Promise.resolve().then(() => {
      if (isCurrent()) return current.current.options.onSessionRefresh();
      return undefined;
    }).catch(() => undefined);
  };
  const activeRunId = queue.snapshot?.activeRunId;
  const startedRunId = queue.snapshot?.latestStarted?.receipt.runId;
  const observed = useRef<{ owner: typeof owner; startedRunId?: string; successor?: string } | null>(null);
  const nextRunId = activeRunId ?? startedRunId;
  const confirmed = nextRunId === (session.activeRunId ?? session.latestRunId) || nextRunId === matchingScope?.runId;
  useEffect(() => {
    if (activeRunId === undefined) return;
    const previous = observed.current;
    // The last queued run may be older than the selected conversation. Only
    // follow an already-finished run if we observed it start here.
    const changed = previous?.owner === owner && previous.startedRunId !== startedRunId;
    const successor = activeRunId ?? (changed ? startedRunId : previous?.owner === owner ? previous.successor : undefined);
    observed.current = { owner, startedRunId, successor };
    if (!active || !nextRunId || nextRunId !== successor || confirmed) return;
    // A session read can fail or return the predecessor after admission. A
    // resolved request alone does not prove that the new run is visible.
    let cancelled = false;
    let timer: number;
    const retry = (attempt: number) => {
      const delay = [0, 500, 1800][attempt];
      if (delay === undefined || cancelled) return;
      timer = window.setTimeout(async () => {
        if (cancelled || !isCurrent()) return;
        try { await current.current.options.onSessionRefresh(); }
        catch { /* Session recovery owns the visible error. */ }
        retry(attempt + 1);
      }, delay);
    };
    retry(0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [owner, active, activeRunId, startedRunId, nextRunId, confirmed]);

  const deliver = (capture: CapturedInput): Promise<boolean> => {
    if (!canAct()) return Promise.resolve(false);
    if (owner.operation) return owner.operation;
    const previousPending = owner.pending;
    const previousError = owner.error;
    owner.pending = { capture, state: "sending" };
    owner.error = null;
    owner.notify();
    const operation: Promise<boolean> = Promise.resolve().then(async () => {
      try {
        if (!canAct()) {
          // Nothing was dispatched. Preserve any earlier uncertain command;
          // the composer still owns a new draft that was not accepted.
          owner.pending = previousPending;
          owner.error = previousError;
          return false;
        }
        const receipt = await owner.commands.submitFollowUp(capture.client, {
          fingerprint: capture.fingerprint, scope: capture.scope, delivery: capture.delivery,
          content: { text: capture.draft.prompt, images: (capture.draft.imageAttachments ?? [])
            .map((image) => ({ dataUrl: image.dataUrl, name: image.name, mediaType: image.mediaType })) },
          configuration: capture.configuration,
        });
        const targetMatches = !("targetTurnId" in receipt) || (receipt.targetTurnId === capture.scope.turnId &&
          receipt.targetRunAttemptId === capture.scope.runAttemptId);
        const accepted = capture.delivery === "queue"
          ? receipt.status === "pending" || receipt.status === "started"
          : receipt.status === "accepted" || receipt.status === "applied" || receipt.status === "unconfirmed";
        if (accepted && targetMatches) {
          owner.pending = null;
          owner.error = receipt.status === "unconfirmed"
            ? "Your steering input was received, but its application was not confirmed. Check the queue and task status; do not resend it." : null;
          // A view callback failure must never turn an accepted command into a transport retry.
          try { if (custody.active) capture.onAcceptedDraft(capture.draft); } catch { /* Receipt remains accepted. */ }
          if (isCurrent()) void queueRef.current.refresh();
          if (receipt.status === "started" || receipt.status === "unconfirmed") refreshSession();
          return true;
        }
        owner.pending = null;
        owner.error = !targetMatches ? "The input receipt does not match its original hosted target. Refresh the task before sending again."
          : receipt.status === "conflict" ? receipt.message
            : "The hosted input was not accepted. Your draft has been kept.";
        if (isCurrent()) void queueRef.current.refresh();
        refreshSession();
        return false;
      } catch {
        // SDK retains the original command/clientInputId under this exact fingerprint.
        owner.pending = { capture, state: "uncertain" };
        owner.error = "Delivery could not be confirmed. Your unchanged input is retained for an explicit retry.";
        return false;
      } finally {
        if (owner.operation === operation) owner.operation = null;
        owner.notify();
      }
    });
    owner.operation = operation;
    return operation;
  };

  const onFollowUpSubmit: DesktopHostedInputQueueControls["onFollowUpSubmit"] = async (draft, selection, delivery) => {
    if (!canAct() || owner.pending || !running || !matchingScope) return false;
    const latest = admittedRunningScope(current.current.options.controller, current.current.options.session);
    if (!latest || latest.turnId !== matchingScope.turnId || latest.runAttemptId !== matchingScope.runAttemptId ||
      latest.runId !== matchingScope.runId) return false;
    const capturedDraft = captureHostedNativeDraft(draft);
    if (capturedDraft.configuration.providerId !== selection.providerId || capturedDraft.configuration.modelId !== selection.modelId) return false;
    const configuration = Object.freeze(createChatThreadInputConfiguration(capturedDraft.configuration));
    const capturedScope = Object.freeze({ ...matchingScope });
    return deliver(Object.freeze({ draft: capturedDraft, scope: capturedScope, delivery, configuration, client,
      onAcceptedDraft: current.current.options.onAcceptedDraft,
      fingerprint: JSON.stringify([bindingKey, session.id, capturedScope, delivery, capturedDraft]),
    }));
  };
  const continuing = owner.resume && sameConversationScope(owner.resume.scope, matchingScope)
    ? owner.resume.state : null;
  const allowed = () => canAct() && !owner.pending && !continuing;
  const canResume = controller?.canSubmit && canResumeConversationTurn(projection, matchingScope);
  const resume = async () => {
    const selected = current.current.options.controller;
    if (!allowed() || !selected?.canSubmit || !matchingScope || !projection || owner.resume?.state === "sending" ||
        !sameConversationScope(selected.scope, matchingScope) ||
        !canResumeConversationTurn(selected.activeProjection, matchingScope) ||
        projection.lastSequence !== selected.activeProjection?.lastSequence) return;
    const target = JSON.stringify([bindingKey, matchingScope, projection.lastSequence]);
    // Keep the same configuration and SDK command ID after an uncertain response.
    if (owner.resumeIntent?.target !== target) {
      const { proactiveDelegation, shareParentHistory } = readDevicePreferences();
      owner.resumeIntent = {
        target,
        configuration: {
          ...(proactiveDelegation === true ? { proactiveDelegation: true } : {}),
          ...(shareParentHistory === true ? { shareParentHistory: true } : {}),
        },
      };
    }
    const { configuration } = owner.resumeIntent;
    owner.resume = { scope: matchingScope, state: "sending" };
    owner.error = null;
    owner.notify();
    try {
      const receipt = await owner.commands.resumeInterruptedTurn(client, {
        scope: matchingScope, expectedTerminalSequence: projection.lastSequence,
        fingerprint: JSON.stringify([target, configuration]),
        // Inherit the original model and mode from the saved run.
        configuration,
      });
      owner.resumeIntent = null;
      if (receipt.status === "resumed") {
        owner.resume = { scope: matchingScope, state: "accepted" };
      } else {
        owner.resume = null;
        owner.error = receipt.message;
      }
    } catch {
      owner.resume = null;
      owner.error = "Resume could not be confirmed. Check saved status before retrying the same continuation.";
    } finally {
      owner.notify();
      refreshSession();
    }
  };
  const notice = owner.error;
  const pending = owner.pending;
  const mutationUnavailableReason = controller?.recoveryRequired
    ? "This task needs recovery review before queued inputs can be changed."
    : undefined;
  return {
    pendingDelivery: pending !== null || Boolean(continuing),
    canFollowUp: active && running && pending === null && session.archivedAt === null && controller?.isMutationAllowed() === true,
    onFollowUpSubmit,
    queuePanel: active ? <>
      {continuing ? (
        <div role="status" className="flex justify-between px-3 py-2 text-sm">
          {continuing === "sending" ? "Resuming…" : "Resume accepted. Loading the continuation…"}
          {continuing === "accepted" && <button type="button" onClick={refreshSession}>Refresh saved status</button>}
        </div>
      ) : canResume && !pending ? (
        <button type="button" className="mx-3 my-2 rounded-full border border-white/20 px-3 py-1.5 text-sm"
          onClick={() => void resume()}>Resume interrupted turn</button>
      ) : null}
      {notice ? <ChatErrorNotice message={notice}
        remediation="The hosted runtime owns input delivery. Retry preserves the original input identity and target; refreshing does not resend it."
        actionLabel={pending?.state === "uncertain" && !mutationUnavailableReason ? "Retry unchanged input" : "Refresh queue"}
        onOpen={pending?.state === "sending" ? undefined : () => {
          if (!isCurrent() || !current.current.options.active) return;
          if (owner.pending?.state === "uncertain" && canAct()) void deliver(owner.pending.capture);
          else { void queueRef.current.refresh(); refreshSession(); }
        }} /> : null}
      <ThreadInputQueuePanel snapshot={queue.snapshot} error={queue.error ?? imagePreviews.error}
        mutationUnavailableReason={mutationUnavailableReason}
        onRetry={() => { imagePreviews.retry(); return queue.refresh(); }}
        resolveImageSource={imagePreviews.resolveAttachmentSource} resolveImageSourceId={imagePreviews.sourceId}
        active={Boolean(target)} queuingEnabled={preferences.followUpBehavior === "queue"}
        onQueuingChange={(enabled) => { if (canAct()) updateComposerPreferences({ followUpBehavior: enabled ? "queue" : "steer" }); }}
        onUpdate={(...args) => allowed() ? queue.update(...args) : Promise.resolve(null)}
        onRemove={(...args) => allowed() ? queue.remove(...args) : Promise.resolve(null)}
        onSteer={target ? (...args) => allowed() ? queue.steer(...args) : Promise.resolve(null) : undefined}
        onStart={!target && controller?.canSubmit ? async (...args) => {
          if (!allowed()) return null;
          const receipt = await queue.start(...args);
          if (receipt?.status === "started" && isCurrent()) refreshSession();
          return receipt;
        } : undefined} />
    </> : null,
  };
}

/** Keep mounted for the bound session, including when another placement is visible. */
export function DesktopHostedInputQueue(props: DesktopHostedInputQueueOptions & {
  readonly children: (controls: DesktopHostedInputQueueControls) => ReactNode;
}) {
  const controls = useDesktopHostedInputQueue(props);
  return props.children(controls);
}
