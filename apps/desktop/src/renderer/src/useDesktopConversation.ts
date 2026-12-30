import { useAppAccount } from "@legioncode/client-ui";
import { loadPersonalSkills, personalNames, personalInstructions } from "@legioncode/sdk/cloud-skills";
import {
  AppServerClientError,
  createAppServerLifecycleClient,
  LocalTurnStartParamsSchema,
  LocalTurnConfigurationSchema,
  type LocalTurnConfiguration,
  mergeLifecycleProjections,
  replayConversationLifecycleProjection,
  readConversationHistoryItems,
  settledTurnCache,
  type AppServerClient,
  type LifecycleProjection,
  type LocalTurnStartParams,
  type LocalThreadHistoryMessagesContinuation,
} from "@legioncode/sdk";
import { beginReplyTiming, useConversationTurnLifecycle } from "@legioncode/client-ui";
import { isDeviceChat, ChatImageAttachmentRefSchema, HarnessAdmissionSelectionSchema, type EventCursor, type Thread, type TurnAdmission } from "@repo/platform-protocol";
import { useEffect, useMemo, useRef, useState } from "react";

import { stopLocalAdmission, checkDesktopDelivery, readDesktopHistoryWindow, retryDesktopDelivery, assertDesktopAdmissionScope as assertScope, type DesktopHistoryWindow, DESKTOP_HISTORY_PAGE_SIZE as HISTORY_PAGE_SIZE } from "./desktop-conversation-history";
const REPLAY_CONCURRENCY = 2;
// IPC sends outlive their view. A rapid return to the same chat should
// read history after its start settles, without delaying any other chat.
const localStarts = new WeakMap<AppServerClient, Map<Thread["id"], Promise<void>>>();

/** Scoped SDK reads and command delivery; lifecycle truth stays in SDK replay. */
export function useDesktopConversation(
  client: AppServerClient,
  thread: Thread,
  enabled: boolean,
  onAdmissionConfirmed?: (admission: TurnAdmission) => void,
  refreshHarnessSelection?: () => void,
) {
  const account = useAppAccount();
  const admissionConfirmed = useRef(onAdmissionConfirmed);
  admissionConfirmed.current = onAdmissionConfirmed;
  const lifecycleClient = useMemo(() => createAppServerLifecycleClient(client), [client]);
  const completed = useMemo(() => settledTurnCache(client,
    JSON.stringify([thread.userId, thread.workspaceId, thread.id])),
    [client, thread.userId, thread.workspaceId, thread.id]);
  const [admissions, setAdmissions] = useState<TurnAdmission[]>([]);
  const [admittedTurnId, setAdmittedTurnId] = useState<TurnAdmission["turn"]["id"] | null>(null);
  const [body, setBody] = useState<Pick<DesktopHistoryWindow, "messages" | "window">>({ messages: [], window: null });
  const [messagesContinuation, setMessagesContinuation] = useState<LocalThreadHistoryMessagesContinuation | null>(null);
  const [navigation, setNavigation] = useState({ key: 0, intent: "latest" as "earlier" | "newer" | "latest" });
  const [completedNavigation, setCompletedNavigation] = useState(navigation);
  const [replayedProjections, setProjections] = useState<Record<string, LifecycleProjection>>({});
  const [loading, setLoading] = useState(true);
  const [historyReady, setHistoryReady] = useState(false);
  const [initialReadSettled, setInitialReadSettled] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [unconfirmedReview, setUnconfirmedReview] = useState<string | null>(null);
  const [deliveryError, setError] = useState<string | null>(null);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [afterCursor, setAfterCursor] = useState<EventCursor | null>(null);
  const [latestPage, setLatestPage] = useState(true);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [nextCursor, setNextCursor] = useState<EventCursor | null>(null);
  const [delivering, setDelivering] = useState(false);
  // Presentation only. Never add an unconfirmed prompt to saved history,
  // command inputs, or agent handoffs.
  const [outgoing, setOutgoing] = useState<Pick<LocalTurnStartParams, "clientRequestId" | "prompt" | "images"> | null>(null);
  const [interrupting, setInterrupting] = useState(false);
  const stopCommand = useRef<Promise<void> | null>(null);
  const scope = useRef<AbortController | null>(null);
  const loadedScope = useRef({ client, workspaceId: thread.workspaceId, threadId: thread.id });
  const scopeMatches = loadedScope.current.client === client && loadedScope.current.workspaceId === thread.workspaceId && loadedScope.current.threadId === thread.id;
  const reviewSource = useRef<TurnAdmission["turn"]["id"] | undefined>(undefined);
  const pendingRequest = useRef<LocalTurnStartParams | null>(null);
  // Draft IDs stay local. A history receipt can arrive after an unconfirmed
  // send restored its attachments alongside new files in the same composer.
  const pendingImageIds = useRef<readonly string[]>([]);
  const [recoveredPrompt, setRecoveredPrompt] = useState<{
    clientRequestId: string; prompt: string; imageIds: readonly string[];
  } | null>(null);
  const commandPending = useRef(false);
  const admittedDelivery = useRef<{
    client: AppServerClient;
    workspaceId: Thread["workspaceId"];
    threadId: Thread["id"];
    turnId: TurnAdmission["turn"]["id"];
    runAttemptId: TurnAdmission["runAttemptId"];
  } | null>(null);
  // Each handler belongs to the read/admission snapshot that rendered it. An
  // accepted command invalidates that snapshot synchronously, before React can
  // commit admissions; only a newly rendered handler may send again.
  const renderedReadScope = scope.current;
  const renderedAdmission = admittedDelivery.current;

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    commandPending.current = false;
    setDelivering(false);
    setInterrupting(false);
    stopCommand.current = null;
    setHistoryReady(false);
    setLoading(enabled);
    setHistoryError(null);
    setUnconfirmedReview(null);
    setReplayError(null);
    if (!scopeMatches || !enabled) {
      setAdmittedTurnId(null);
      setOutgoing(null);
    }
    if (!scopeMatches) {
      setInitialReadSettled(false);
      setError(null);
      admittedDelivery.current = null;
      pendingRequest.current = null;
      setAdmissions([]);
      setBody({ messages: [], window: null });
      setMessagesContinuation(null);
      setProjections({});
      setAfterCursor(null);
      setLatestPage(true);
      setHasEarlier(false);
      setNextCursor(null);
      setRecoveredPrompt(null);
      loadedScope.current = { client, workspaceId: thread.workspaceId, threadId: thread.id };
    }
    if (!scopeMatches && (afterCursor !== null || !latestPage || messagesContinuation !== null)) return () => { controller.abort(); };
    if (!enabled) {
      setInitialReadSettled(false);
      setAdmissions([]);
      setBody({ messages: [], window: null });
      setMessagesContinuation(null);
      setProjections({});
      return () => { controller.abort(); };
    }
    void (async () => {
      const starting = localStarts.get(client)?.get(thread.id);
      if (starting) {
        await starting;
        if (controller.signal.aborted || scope.current !== controller) return;
      }
      const page = await readDesktopHistoryWindow(client, thread, {
        workspaceId: thread.workspaceId, threadId: thread.id,
        ...(messagesContinuation ? { messagesContinuation, messageLimit: 100 } : {
          afterCursor, limit: HISTORY_PAGE_SIZE, messageLimit: 100,
          ...(latestPage ? { latest: true } : {}),
        }),
      }, { admissions, ...body, nextCursor, hasEarlier }, controller.signal);
      if (controller.signal.aborted || scope.current !== controller) return;
      const history = page.admissions;
      setNextCursor(page.nextCursor);
      setHasEarlier(page.hasEarlier);
      setBody({ messages: page.messages, window: page.window });
      setCompletedNavigation(navigation);
      const pending = pendingRequest.current;
      const receipt = pending && history.find((item) => item.clientRequestId === pending.clientRequestId);
      if (pending && receipt) {
        assertReceiptMatchesPrompt(receipt, pending, Boolean(reviewSource.current));
        // An acknowledged prompt recovered from history owns the same turn
        // as a direct receipt, including any pending preview comparison.
        try { admissionConfirmed.current?.(receipt); }
        catch { console.warn("Confirmed Thread metadata refresh could not be started"); }
        pendingRequest.current = null;
        if (!reviewSource.current) setRecoveredPrompt({ clientRequestId: pending.clientRequestId, prompt: pending.prompt, imageIds: pendingImageIds.current });
        setError(null);
      }
      // The fresh page has authorized these exact attempts. Never reuse an
      // admission, a prompt, or a cursor from the previously selected chat.
      const snapshots: Record<string, LifecycleProjection> = {};
      for (const item of history) {
        const saved = completed.read(item.turn.id, { threadId: thread.id, runAttemptId: item.runAttemptId });
        if (saved) snapshots[item.turn.id] = saved;
      }
      setProjections((current) => {
        const visible = { ...snapshots };
        for (const item of history) {
          const prior = current[item.turn.id];
          if (!visible[item.turn.id] && prior?.runtimeAttempt?.threadId === thread.id &&
              prior.runtimeAttempt.runAttemptId === item.runAttemptId) visible[item.turn.id] = prior;
        }
        return visible;
      });
      setAdmissions(history);
      setOutgoing(null);
      setAdmittedTurnId(null);
      setHistoryReady(true);
      setInitialReadSettled(true);
      setLoading(false);
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setOutgoing(null);
      setAdmittedTurnId(null);
      setHistoryError(error instanceof Error ? error.message : "Saved local conversation could not be loaded.");
      setInitialReadSettled(true);
      setLoading(false);
    });
    return () => { controller.abort(); };
  }, [client, lifecycleClient, completed, thread.id, thread.workspaceId, reload, afterCursor, latestPage, messagesContinuation, navigation.key, enabled]);

  const latest = enabled && scopeMatches ? admissions.at(-1) ?? null : null;
  const followsLatest = Boolean(enabled && scopeMatches && latestPage && nextCursor === null && !body.window?.hasLater);
  // Keep history and controls tied to the independently confirmed latest page.
  const savedLatest = followsLatest && !admittedTurnId && latest && thread.lastTerminalTurnId === latest.turn.id
    ? replayedProjections[latest.turn.id] : null;
  const settled = savedLatest?.terminal && !savedLatest.recovery && !savedLatest.pendingApproval &&
    savedLatest.runtimeAttempt?.threadId === thread.id && savedLatest.runtimeAttempt.runAttemptId === latest?.runAttemptId
    ? savedLatest : null;
  const active = useConversationTurnLifecycle(admittedTurnId ?? latest?.turn.id, followsLatest && !settled, lifecycleClient);
  const activeProjection = settled ?? (followsLatest && active.isReplayReady && active.projection?.turnId === latest?.turn.id
    ? active.projection : null);
  // Only the host dispatches approved reviews. A newly admitted turn is
  // discovered through canonical history, including after reopening a chat.
  const reviewContent = latest?.userMessage.type === "user_message" ? latest.userMessage.content : undefined;
  const remaining = latest?.run.harnessSelection?.selection?.harness === "codex" && Array.isArray(reviewContent?.reviewTargets)
    ? reviewContent.reviewTargets.length : reviewContent?.reviewsRemaining;
  const terminalState = activeProjection?.terminal?.state;
  useEffect(() => {
    if (!followsLatest || !terminalState || typeof remaining !== "number" || !latest) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let tries = 0;
    const check = async () => {
      if (!remaining || terminalState !== "completed") {
        refreshHarnessSelection?.();
        return;
      }
      try {
        const saved = await client.getThread(thread.id, controller.signal);
        if (controller.signal.aborted) return;
        if (saved.workspaceId !== thread.workspaceId || saved.id !== thread.id) throw new Error();
        if ((saved.activeRunId && saved.activeRunId !== latest.run.id) ||
            (saved.lastTerminalTurnId && saved.lastTerminalTurnId !== latest.turn.id)) {
          refreshHarnessSelection?.();
          setReload(value => value + 1);
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (++tries < 30) timer = window.setTimeout(check, 1000);
      else {
        refreshHarnessSelection?.();
        setUnconfirmedReview(latest.turn.id);
      }
    };
    timer = window.setTimeout(check, 750);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [client, thread.id, thread.workspaceId, latest, terminalState, followsLatest, remaining, refreshHarnessSelection]);

  const projections = useMemo(
    () => mergeLifecycleProjections(replayedProjections, {}, activeProjection),
    [replayedProjections, activeProjection],
  );
  const executionActive = Boolean(activeProjection && activeProjection.lastSequence > 0 && !activeProjection.terminal);
  const awaitingActiveReplay = Boolean(followsLatest && latest && !settled && !active.isReplayReady);

  // Historical projections are independent reads: an old failure cannot prevent
  // the selected attempt's SDK replay/live continuation from rendering.
  useEffect(() => {
    if (!enabled || !scopeMatches) return;
    const controller = new AbortController();
    const history = admissions.filter((item) => {
      if (followsLatest && item.turn.id === latest?.turn.id) return false;
      const saved = replayedProjections[item.turn.id];
      return !saved?.terminal || saved.runtimeAttempt?.runAttemptId !== item.runAttemptId ||
        saved.runtimeAttempt?.threadId !== item.turn.threadId;
    }).reverse();
    setReplayError(null);
    void readConversationHistoryItems(history, {
      concurrency: REPLAY_CONCURRENCY,
      signal: controller.signal,
      read: (admission, signal) => replayConversationLifecycleProjection({
        turnId: admission.turn.id, lifecycleClient, signal,
      }),
      publish: (admission, result) => {
        if (result.status === "rejected") {
          setReplayError(result.reason instanceof Error ? result.reason.message : "An earlier turn's lifecycle could not be loaded.");
          return;
        }
        const projection = result.value;
        if (!projection) return;
        if (projection.runtimeAttempt && (projection.runtimeAttempt.threadId !== admission.turn.threadId ||
            projection.runtimeAttempt.runAttemptId !== admission.runAttemptId)) {
          setReplayError("Saved workflow belongs to a different attempt.");
          return;
        }
        completed.remember(projection);
        setProjections(current => mergeLifecycleProjections(current, { [admission.turn.id]: projection }, null));
      },
    });
    return () => controller.abort();
  }, [admissions, enabled, scopeMatches, followsLatest, latest?.turn.id, lifecycleClient, completed]);

  useEffect(() => {
    // The live hook already publishes each delta. Retain only snapshots
    // needed across a handoff to history or an ownership recovery.
    if (!activeProjection?.terminal && !activeProjection?.recovery) return;
    completed.remember(activeProjection);
    setProjections((current) => current[activeProjection.turnId] === activeProjection
      ? current : mergeLifecycleProjections(current, {}, activeProjection));
    if (!activeProjection.terminal) return;
    stopCommand.current = null;
    setInterrupting(false);
  }, [activeProjection, completed]);

  useEffect(() => {
    if (!activeProjection?.inputSequence || !followsLatest || loading || delivering || interrupting || !historyReady) return;
    const owner = scope.current;
    const controller = new AbortController();
    // Refresh the bounded tail without resetting Stop, the composer, or the live subscription.
    void readDesktopHistoryWindow(client, thread, {
      workspaceId: thread.workspaceId, threadId: thread.id, afterCursor: null,
      latest: true, limit: HISTORY_PAGE_SIZE, messageLimit: 100,
    }, null, controller.signal).then((page) => {
      if (controller.signal.aborted || owner !== scope.current || owner?.signal.aborted) return;
      if (page.admissions.at(-1)?.turn.id !== activeProjection.turnId) {
        setMessagesContinuation(null);
        setReload((value) => value + 1);
        return;
      }
      setBody({ messages: page.messages, window: page.window });
      setHistoryError(null);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || owner !== scope.current || owner?.signal.aborted) return;
      setHistoryError(error instanceof Error ? error.message : "Could not refresh messages.");
    });
    return () => controller.abort();
  }, [client, thread.id, thread.workspaceId, activeProjection?.turnId, activeProjection?.inputSequence,
    followsLatest, loading, delivering, interrupting, historyReady]);

  async function submit(
    prompt: string,
    configuration: LocalTurnConfiguration,
    expectedSelection: NonNullable<Awaited<ReturnType<AppServerClient["getProviderSelection"]>>> | undefined,
    harnessSelection: NonNullable<LocalTurnStartParams["harnessSelection"]>,
    images?: LocalTurnStartParams["images"],
    queuedSource?: LocalTurnStartParams["queuedSource"],
    draftImageIds: readonly string[] = [],
    reviewTurnId?: TurnAdmission["turn"]["id"],
    reviewTargets?: LocalTurnStartParams["reviewTargets"],
    reportId?: string,
  ): Promise<boolean> {
    const recordTurn = beginReplyTiming("desktop");
    const controller = scope.current;
    if (
      !enabled ||
      !scopeMatches ||
      !controller ||
      controller !== renderedReadScope ||
      controller.signal.aborted ||
      admittedDelivery.current !== renderedAdmission ||
      loadedScope.current.client !== client ||
      loadedScope.current.workspaceId !== thread.workspaceId ||
      loadedScope.current.threadId !== thread.id ||
      commandPending.current ||
      localStarts.get(client)?.has(thread.id) ||
      !historyReady ||
      loading ||
      nextCursor !== null ||
      !latestPage ||
      body.window?.hasLater ||
      (latest !== null && (!activeProjection || !activeProjection.terminal))
    )
      return false;
    const retryingUnconfirmedRequest = pendingRequest.current !== null;
    if (retryingUnconfirmedRequest && reviewSource.current !== reviewTurnId)
      throw new Error("Confirm the previous delivery in saved history before sending.");
    if (reviewTurnId && (latest?.turn.id !== reviewTurnId || activeProjection?.terminal?.state !== "completed"))
      return false;
    const external = harnessSelection.selection !== null && !isDeviceChat(harnessSelection.selection);
    if (external && (queuedSource || images?.length || configuration.contextAction || configuration.mcpTools)) {
      throw new Error("Local agents accept text only. Remove attachments and context changes or use Native.");
    }
    if (external !== (expectedSelection === undefined)) {
      throw new Error("Review the selected agent and model before sending.");
    }
    if (pendingRequest.current && JSON.stringify(pendingRequest.current.harnessSelection) !== JSON.stringify(harnessSelection)) {
      throw new Error("The saved agent changed. Check delivery in saved history before retrying.");
    }
    if (reportId !== undefined && (retryingUnconfirmedRequest || !reportId.startsWith("agent-report-") ||
        configuration.mode !== "plan" || configuration.productMode !== "ask_always" ||
        images?.length || queuedSource || interrupting)) return false;
    // Local contract rejection must never claim a delivery identity or alter
    // conversation errors. Post-dispatch failures below remain unconfirmed.
    if (!reportId && !retryingUnconfirmedRequest && personalNames(prompt).length) {
      if (!account || account.offline) throw new Error("Connect your account to load personal skills.");
      const library = account.cloudClient();
      const personalSkills = await loadPersonalSkills(prompt, name => library.personalSkills({ action: "read", name }));
      personalInstructions(prompt, personalSkills, configuration.mode);
      if (controller.signal.aborted || controller !== scope.current || pendingRequest.current ||
          admittedDelivery.current !== renderedAdmission) return false;
      configuration = { ...configuration, personalSkills };
    }
    const params = LocalTurnStartParamsSchema.safeParse(
      {
        workspaceId: thread.workspaceId,
        threadId: thread.id,
        prompt,
        clientRequestId: reportId ?? pendingRequest.current?.clientRequestId ?? crypto.randomUUID(),
        ...(external ? {} : { ...configuration, expectedSelection }),
        ...(queuedSource ? { queuedSource } : {}),
        ...(reviewTargets ? { reviewTargets } : {}),
        harnessSelection,
        ...(images?.length ? { images } : {}),
      },
    );
    if (!params.success) {
      throw new Error(
        params.error.issues[0]?.message ?? "Update the prompt before sending.",
      );
    }
    if (
      pendingRequest.current &&
      (pendingRequest.current.prompt !== params.data.prompt ||
        JSON.stringify(pendingRequest.current.reviewTargets) !== JSON.stringify(params.data.reviewTargets) ||
        pendingRequest.current.contextAction !== params.data.contextAction ||
        JSON.stringify(pendingRequest.current.mcpTools) !== JSON.stringify(params.data.mcpTools) ||
        JSON.stringify(pendingRequest.current.images ?? []) !==
          JSON.stringify(params.data.images ?? []))
    ) {
      setError(
        "The previous prompt is unconfirmed. Retry its unchanged draft or reload saved history first.",
      );
      return false;
    }
    if (commandPending.current || localStarts.get(client)?.has(thread.id)) return false;
    const request = pendingRequest.current ?? params.data;
    // Reports own their retry identity in the worker tray. They must never
    // take over draft recovery, attachments or the composer's retry route.
    if (reportId) {
      const saved = admissions.find(item => item.clientRequestId === reportId);
      if (saved) {
        assertScope(saved, thread);
        assertReceiptMatchesPrompt(saved, request);
        return true;
      }
    } else {
      if (!pendingRequest.current) pendingImageIds.current = draftImageIds;
      reviewSource.current = reviewTurnId;
      pendingRequest.current = request;
    }
    commandPending.current = true;
    setOutgoing({ clientRequestId: request.clientRequestId, prompt: request.prompt, images: request.images });
    setDelivering(true);
    setError(null);
    const notify = admissionConfirmed.current;
    const starts = localStarts.get(client) ?? new Map<Thread["id"], Promise<void>>();
    localStarts.set(client, starts);
    let dispatched = retryingUnconfirmedRequest;
    const start = async () => {
      if (retryingUnconfirmedRequest || reportId) return retryDesktopDelivery(client, thread, latest, request, controller.signal);
      if (reviewTurnId) {
        const receipt = await checkDesktopDelivery(client, thread, latest, request, controller.signal);
        controller.signal.throwIfAborted();
        if (receipt) return receipt;
      }
      dispatched = true;
      return client.startTurn(request);
    };
    try {
      const starting = start();
      starts.set(thread.id, starting.then(() => undefined, () => undefined));
      const admission = await starting;
      assertScope(admission, thread);
      assertReceiptMatchesPrompt(admission, request, Boolean(reviewTurnId));
      try {
        notify?.(admission);
      } catch {
        console.warn("Confirmed Thread metadata refresh could not be started");
      }
      // Let the original composer settle its submitted attachments. Never
      // project the receipt into a different thread or initiate another send.
      if (controller.signal.aborted || scope.current !== controller) return true;
      admittedDelivery.current = {
        client, workspaceId: thread.workspaceId, threadId: thread.id,
        turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
      };
      recordTurn(admission.turn.id);
      setAdmittedTurnId(admission.turn.id);
      setHistoryReady(false);
      setMessagesContinuation(null);
      setLatestPage(true);
      setAfterCursor(null);
      setNavigation((value) => ({ key: value.key + 1, intent: "latest" }));
      setReload((value) => value + 1);
      pendingRequest.current = null;
      return true;
    } catch (error) {
      if (!controller.signal.aborted && scope.current === controller) {
        setOutgoing(null);
        if (reviewTurnId && !dispatched) {
          if (pendingRequest.current === request) pendingRequest.current = null;
          setReload(value => value + 1);
          throw new Error("Could not confirm the latest build. Check saved history before reviewing.");
        }
        if (reportId) {
          throw new Error("Could not confirm the Cloud report in this local chat. Check saved history and retry.");
        }
        // This boundary rejection proves only the current attempt was not dispatched.
        // An earlier uncertain attempt can still have admitted the same identity.
        const operationCode =
          error instanceof AppServerClientError &&
          error.code === "server_error" &&
          error.serverError &&
          "operationCode" in error.serverError
            ? error.serverError.operationCode
            : null;
        if (external && !retryingUnconfirmedRequest && error instanceof AppServerClientError &&
            error.code === "server_error" && error.serverCode === "invalid_request" &&
            pendingRequest.current?.clientRequestId === request.clientRequestId) {
          pendingRequest.current = null;
          refreshHarnessSelection?.();
          throw new Error("The local agent rejected this request. Check the saved selection and retry your draft.");
        }
        if (request.queuedSource && !retryingUnconfirmedRequest &&
            pendingRequest.current?.clientRequestId === request.clientRequestId &&
            (operationCode === "local_queue_source_changed" || operationCode === "local_queue_source_busy" ||
             operationCode === "local_queue_source_unavailable")) {
          pendingRequest.current = null;
          if (operationCode === "local_queue_source_busy") {
            throw new Error("Another task is writing to this workspace. Your draft is still here. Check the original queue before retrying.");
          }
          throw new Error(operationCode === "local_queue_source_changed"
            ? "The original message changed or already started. Check the queue before sending again."
            : "This workspace cannot move queued messages into a side chat.");
        }
        if (
          operationCode === "local_folder_closure_unconfirmed" &&
          !retryingUnconfirmedRequest &&
          pendingRequest.current?.clientRequestId === request.clientRequestId
        ) {
          pendingRequest.current = null;
          throw new Error("Cleanup for the earlier folder task could not be confirmed. Your draft is still here.");
        }
        if (!retryingUnconfirmedRequest &&
            (operationCode === "LOCAL_CODEX_ACCOUNT_UNVERIFIED" ||
             operationCode === "local_harness_execution_unavailable" ||
             operationCode === "local_harness_selection_changed") &&
            pendingRequest.current?.clientRequestId === request.clientRequestId) {
          pendingRequest.current = null;
          refreshHarnessSelection?.();
          if (operationCode === "LOCAL_CODEX_ACCOUNT_UNVERIFIED") {
            throw new Error("Codex could not verify the saved account. Reconnect it in Coding agents or choose another agent. Your draft is still here.");
          }
          throw new Error(operationCode === "local_harness_selection_changed"
            ? "The saved agent changed before delivery. Review the agent selection and retry your draft."
            : "The saved agent is unavailable on This Mac. Your draft is still here.");
        }
        const freshInputRejection =
          !retryingUnconfirmedRequest &&
          (operationCode === "local_provider_selection_changed" ||
            operationCode === "local_model_unavailable" ||
            operationCode === "local_provider_discovery_unavailable" ||
            operationCode === "local_credential_binding_unavailable" ||
            operationCode === "local_reasoning_effort_unsupported" ||
            operationCode === "local_image_unavailable" ||
            operationCode === "local_image_validation_failed" ||
            operationCode === "local_image_model_unsupported");
        if (freshInputRejection) {
          if (pendingRequest.current?.clientRequestId === request.clientRequestId)
            pendingRequest.current = null;
          if (operationCode === "local_reasoning_effort_unsupported") {
            throw new Error("The selected model no longer supports this reasoning effort. Choose Default or another model, then retry your draft.");
          }
          if (operationCode === "local_credential_binding_unavailable") {
            throw new Error("Open provider setup to unlock or reconnect the selected provider, then retry your draft.");
          }
          if (operationCode === "local_image_model_unsupported") {
            throw new Error("This conversation includes images. Choose a model that accepts images and retry.");
          }
          if (operationCode === "local_image_unavailable") {
            throw new Error("An image in this conversation could not be loaded. Check project access and retry.");
          }
          throw new Error(
            operationCode === "local_provider_selection_changed"
              ? "The selected model changed before delivery. Select your model again and retry your kept draft."
              : operationCode === "local_model_unavailable" || operationCode === "local_provider_discovery_unavailable"
              ? "The selected model is unavailable. Open provider setup, choose an available model, then retry your kept draft."
              : "An image could not be processed. Remove it or export it again and retry.",
          );
        }
        if (
          !retryingUnconfirmedRequest &&
          error instanceof AppServerClientError &&
          error.code === "server_error" &&
          error.serverCode === "protocol_incompatible"
        ) {
          if (
            pendingRequest.current?.clientRequestId === request.clientRequestId
          ) {
            pendingRequest.current = null;
            throw new Error(
              "The local runtime needs a compatible Desktop connection. Copy your draft and restart Desktop before retrying.",
            );
          }
        }
        setError(
          "Prompt delivery is unconfirmed. Retry the unchanged draft using the same request identity, or reload saved history.",
        );
      }
      return false;
    } finally {
      starts.delete(thread.id);
      if (scope.current === controller) {
        commandPending.current = false;
        setDelivering(false);
      }
    }
  }

  async function stop(): Promise<void> {
    const controller = scope.current;
    if (!enabled || !scopeMatches || !historyReady || loading || !latestPage || nextCursor !== null || body.window?.hasLater || !executionActive || !controller || controller.signal.aborted || !latest || projections[latest.turn.id]?.terminal) return;
    if (stopCommand.current) return stopCommand.current;
    setInterrupting(true);
    const request = stopLocalAdmission(client, latest).then(() => {
      if (controller.signal.aborted || scope.current !== controller) return;
      // A receipt requests another canonical read; it never settles the projection.
      active.retry();
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && scope.current === controller) {
        stopCommand.current = null;
        setInterrupting(false);
      }
      throw error;
    });
    stopCommand.current = request;
    return request;
  }

  const scopeReadable = enabled && scopeMatches;
  // Replay and history load concurrently. A matching admission already
  // authorizes display of its stream, never commands against the prior page.
  const stream = active.projection;
  const outgoingStream = admittedTurnId && followsLatest && active.isReplayReady &&
    renderedAdmission?.client === client && renderedAdmission.workspaceId === thread.workspaceId &&
    renderedAdmission.threadId === thread.id && renderedAdmission.turnId === admittedTurnId &&
    stream?.turnId === admittedTurnId && stream.runtimeAttempt?.threadId === thread.id &&
    stream.runtimeAttempt.runAttemptId === renderedAdmission.runAttemptId ? stream : null;
  const historyLoading = enabled && (loading || !scopeMatches);
  const submissionUnavailableReason = !scopeReadable || historyLoading
    ? "Loading saved conversation before sending."
    : historyError
      ? "Reload saved history before sending another message."
      : !historyReady
        ? "Read saved conversation before sending another message."
        : delivering
          ? "Confirming message delivery…"
          : nextCursor !== null || !latestPage || body.window?.hasLater
            ? "Return to the latest turns before sending another message."
            : awaitingActiveReplay || (latest && !activeProjection)
              ? "Read the admitted turn's runtime status before sending another message."
              : activeProjection && !activeProjection.terminal && !executionActive
                ? "Waiting for the admitted turn's canonical runtime status."
                : undefined;

  return {
    admissions: scopeReadable ? admissions : [],
    messages: scopeReadable ? body.messages : [],
    messagesWindow: scopeReadable ? body.window : null,
    historyNavigation: { key: String(completedNavigation.key), intent: completedNavigation.intent },
    projections: scopeReadable ? projections : {},
    loading: historyLoading,
    initialLoading: historyLoading && (!initialReadSettled || !scopeMatches),
    historyReady: scopeReadable && historyReady,
    historyError: scopeReadable ? historyError : null,
    reviewUnconfirmed: scopeReadable && followsLatest && unconfirmedReview === latest?.turn.id,
    deliveryError: scopeReadable ? deliveryError : null,
    historicalReplayError: scopeReadable ? replayError : null,
    continuationError: scopeReadable ? active.error : null,
    continuation: scopeReadable ? active.continuationStatus : null,
    activeProjection: scopeReadable ? activeProjection : null,
    awaitingActiveReplay: scopeReadable && awaitingActiveReplay && active.continuationStatus !== "stopped",
    deliveryPending: scopeReadable && delivering,
    outgoing: scopeReadable && outgoing && (delivering || admittedTurnId)
      ? { ...outgoing, stream: outgoingStream } : null,
    executionActive: scopeReadable && executionActive,
    submissionUnavailableReason,
    nextPage: enabled && historyReady && !loading && (body.window?.hasLater || nextCursor) ? () => {
      setNavigation((value) => ({ key: value.key + 1, intent: "newer" }));
      if (body.window?.hasLater) {
        setMessagesContinuation({ turnIds: body.window.turnIds, throughCursor: body.window.throughCursor,
          direction: "forward", cursor: body.window.lastCursor });
      } else { setMessagesContinuation(null); setLatestPage(false); setAfterCursor(nextCursor); }
    } : null,
    firstPage: enabled && historyReady && !loading && (body.window?.hasEarlier || afterCursor !== null || (latestPage && hasEarlier)) ? () => {
      setNavigation((value) => ({ key: value.key + 1, intent: "earlier" }));
      if (body.window?.hasEarlier) {
        setMessagesContinuation({ turnIds: body.window.turnIds, throughCursor: body.window.throughCursor,
          direction: "backward", cursor: body.window.firstCursor });
      } else { setMessagesContinuation(null); setLatestPage(false); setAfterCursor(null); }
    } : null,
    hasNewerPages: enabled && (nextCursor !== null || !latestPage || body.window?.hasLater === true),
    reviewRetry: reviewSource.current && pendingRequest.current?.expectedSelection ? {
      turnId: reviewSource.current, prompt: pendingRequest.current.prompt, route: pendingRequest.current.expectedSelection,
    } : undefined,
    pendingSelection: pendingRequest.current?.expectedSelection ?? null,
    pendingConfiguration: pendingRequest.current
      ? LocalTurnConfigurationSchema.parse({
          mode: pendingRequest.current.mode,
          productMode: pendingRequest.current.productMode,
          reasoningEffort: pendingRequest.current.reasoningEffort,
          contextAction: pendingRequest.current.contextAction,
          mcpTools: pendingRequest.current.mcpTools,
        })
      : null,
    recoveredPrompt: scopeReadable ? recoveredPrompt : null,
    submit, stop, interrupting: scopeMatches && interrupting,
    canStop: Boolean(scopeReadable && historyReady && !loading && latestPage && nextCursor === null && !body.window?.hasLater && !interrupting && latest && executionActive),
    retry: active.retry,
    reload: () => { setMessagesContinuation(null); setLatestPage(true); setAfterCursor(null); setNavigation((value) => ({ key: value.key + 1, intent: "latest" })); setReload((value) => value + 1); },
  };
}

export function assertReceiptMatchesPrompt(admission: TurnAdmission, request: LocalTurnStartParams, review = false): void {
  const raw = admission.userMessage.type === "user_message" ? admission.userMessage.content.configuration : undefined;
  const configuration = LocalTurnConfigurationSchema.parse(raw ?? {});
  if ((review || request.clientRequestId.startsWith("agent-report-") || isDeviceChat(request.harnessSelection?.selection)) && (admission.run.mode !== "plan" || !raw || configuration.mode !== "plan" ||
      configuration.productMode !== "ask_always")) {
    throw new Error("Saved admission does not match the read-only review.");
  }
  const saved = admission.run.harnessSelection;
  const requested = request.harnessSelection;
  const device: boolean = isDeviceChat(requested?.selection);
  if (!requested || !saved ||
      saved.environmentId !== requested.environmentId ||
      saved.selectionRevision !== requested.selectionRevision ||
      JSON.stringify(saved.selection) !== JSON.stringify(requested.selection) ||
      admission.clientRequestId !== request.clientRequestId ||
      admission.userMessage.type !== "user_message" ||
      admission.userMessage.content.text !== request.prompt ||
      JSON.stringify(admission.userMessage.content.reviewTargets) !== JSON.stringify(request.reviewTargets) ||
      configuration.contextAction !== request.contextAction ||
      JSON.stringify(configuration.mcpTools) !== JSON.stringify(request.mcpTools) ||
      (requested.selection && !device
        ? admission.run.modelId !== requested.selection.modelId ||
          JSON.stringify(HarnessAdmissionSelectionSchema.parse(admission.userMessage.content.harnessSelection)) !== JSON.stringify(requested)
        : admission.run.providerId !== request.expectedSelection?.providerId ||
          admission.run.modelId !== request.expectedSelection?.modelId)) {
    throw new Error("Saved admission does not match the submitted prompt and route");
  }
  const sent = request.images ?? [];
  const images = ChatImageAttachmentRefSchema.array().safeParse(admission.userMessage.content.images ?? []);
  if (!images.success || images.data.length !== sent.length || images.data.some((image, index) => {
    const original = sent[index]!;
    return image.name !== original.name || image.mediaType !== original.mediaType;
  })) throw new Error("Saved images do not match the submitted attachments");
}
