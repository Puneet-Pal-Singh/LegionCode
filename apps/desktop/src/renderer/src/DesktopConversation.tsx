import { isWorktreeCommand, WorktreeBlocked } from "./desktop-worktree-intent";
import { sendWorktree, type WorktreeLaunch } from "./desktop-worktree-launch";
import { DesktopLocalDelegation, type LocalDelegationControls } from "./DesktopLocalDelegation";
import { useDesktopWorkerHost, useLocalChats } from "./useDesktopCloudWorkers";
import { useDesktopLocalPeer, type LocalLaunch } from "./useDesktopLocalPeer";
import { PreviewComparison, PreviewComparisonResult, PreviewComparisonStatus } from "./DesktopPreviewComparison";
import { TurnControls } from "@legioncode/client-ui";
import { useDesktopSavedRead } from "./DesktopSavedRead";
import { desktopDraftPrompt, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  CloudWorkerHost,
  QuestionDock,
  hasPendingChatExchange,
  hasPendingQuestion,
  ConversationContinuationNotice,
  ChatInterfaceView,
  LocalSubagentInspector,
  useCompletedTurnReview,
  type ChatImageAttachmentDraftBinding,
  type ModelPickerHarness,
  buildChatEntries,
  convertConversationHistoryMessages,
  useChatAutoScroll,
} from "@legioncode/client-ui";
import {
  LocalTurnConfigurationSchema,
  type LocalTurnConfigurationOptions,
  type LocalTurnStartParams,
  type AppServerClient,
  buildConversationTurns,
  projectConversationHistoryMessages,
} from "@legioncode/sdk";
import { childChatRequest, isDeviceChat, type Thread, type TurnAdmission } from "@repo/platform-protocol";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DesktopApproval } from "./DesktopApproval";
import { DesktopComposer, type DesktopComposerProps } from "./DesktopComposer";
import { useQueueSideChat } from "./useQueueSideChat";
import { useDesktopThreadInputs, type OpenSideChat } from "./useDesktopThreadInputs";
import { DesktopComposerWorkspaceBar, type LocalProjectChoices } from "./DesktopComposerWorkspaceBar";
import {
  useDesktopImagePreviews,
} from "./useDesktopImagePreviews";
import { useLocalAgentReview } from "./useLocalAgentReview";
import { useDesktopHarnessSelection } from "./useDesktopHarnessSelection";
import { useDesktopConversation } from "./useDesktopConversation";
import type { DesktopSavedReviewTurn } from "./useDesktopSavedReviewSelection";
import { DesktopThreadDraftContext, useDesktopThreadComposerDraft, type DesktopComposerDraftHandoff } from "./useDesktopComposerDraft";

export type DesktopExecutionAvailability =
  | { available: true }
  | { available: false; reason: string };

interface Props {
  delegation?: LocalDelegationControls;
  worktreeLaunch?: WorktreeLaunch;
  active?: boolean;
  threads?: readonly Thread[];
  onThreadsChanged?: () => void;
  openSideChat?: OpenSideChat;
  sideMove?: { source: NonNullable<LocalTurnStartParams["queuedSource"]>; setMoving: (value: boolean) => void };
  onPlacementChange?: (placement: "local" | "cloud") => void;
  client: AppServerClient;
  thread: Thread;
  execution: DesktopExecutionAvailability;
  threadInputsAvailable: boolean;
  environmentId: string | null;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onSideChat?: () => void;
  onOpenToolSettings?: DesktopComposerProps["onOpenToolSettings"];
  onManageModels: () => void;
  harnesses?: readonly ModelPickerHarness[];
  providerRevision: number;
  configurationOptions: LocalTurnConfigurationOptions | null;
  workspaceGrantAt: string;
  fileAvailability: { available: true } | { available: false; reason: string };
  projectName?: string;
  localMachine: import("@legioncode/client-ui").ComposerWorkspaceBarProps["localMachine"];
  projectChoices?: LocalProjectChoices;
  onProjectClick?: () => void;
  projectChangeUnavailableReason?: string;
  onReviewTurn?: (turn: DesktopSavedReviewTurn) => void;
  onLatestReviewTurn?: (turn: DesktopSavedReviewTurn | null) => void;
  onAdmissionConfirmed?: (admission: TurnAdmission) => void;
  draftHandoff?: DesktopComposerDraftHandoff | null;
  browserDraft?: BrowserDraftBinding;
  imageDraft: ChatImageAttachmentDraftBinding;
  providerReady?: boolean;
}

export function DesktopConversation(props: Props) {
  return (
    <ConversationPair
      key={`${props.thread.workspaceId}:${props.workspaceGrantAt}:${props.thread.id}`}
      {...props}
    />
  );
}

function ConversationPair(props: Props) {
  const { open, startEmpty, side, close, imageDraft, moving, setMoving, onAdmitted } = useQueueSideChat(props);
  const [hidden, setHidden] = useState(false);
  const [sideError, setSideError] = useState(false);
  const visible = Boolean(side && !hidden);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1" inert={visible}>
        {sideError && <div role="alert" className="absolute right-4 top-3 z-20 rounded-lg bg-zinc-800 p-3 text-sm">
          Could not open a side chat. <button className="underline" onClick={() => setSideError(false)}>Dismiss</button>
        </div>}
        <SelectedConversation {...props} openSideChat={side ? undefined : open}
          onSideChat={() => {
            setSideError(false);
            setHidden(false);
            if (!side) void startEmpty().catch(() => setSideError(true));
          }}
          active={props.active !== false && !visible} />
      </div>
      {side && hidden ? (
        <button type="button" onClick={() => setHidden(false)}
          className="absolute right-4 top-3 z-20 rounded-full border border-white/10 bg-zinc-800 px-4 py-2 text-sm">
          Show side chat
        </button>
      ) : null}
      {side ? (
        <aside aria-label="Side chat" hidden={hidden} style={hidden ? { display: "none" } : undefined}
          className="absolute inset-y-0 right-0 z-30 flex w-full max-w-[540px] flex-col border-l border-white/10 bg-[var(--lc-color-background)] shadow-2xl">
          <div className="flex items-center justify-between gap-2 px-5 py-3 text-sm">
            Side chat
            <div className="flex gap-1">
              <button type="button" autoFocus onClick={() => setHidden(true)}
                className="rounded-full px-3 py-1 text-zinc-400 hover:bg-white/10 hover:text-white">
                Hide
              </button>
              <button type="button" disabled={moving} onClick={close}
                className="rounded-full px-3 py-1 text-zinc-400 hover:bg-white/10 hover:text-white">
                Close
              </button>
            </div>
          </div>
          {side.source && (
            <p role="status" className="px-5 pb-2 text-xs leading-5 text-[var(--lc-color-text-secondary)]">
              The original stays queued until this chat accepts your message. It may start there first.
            </p>
          )}
          <SelectedConversation {...props} sideMove={side.source ? { source: side.source, setMoving } : undefined} delegation={undefined} worktreeLaunch={undefined} thread={side.thread} imageDraft={imageDraft} active={props.active !== false && visible}
            draftHandoff={side.handoff} browserDraft={undefined}
            onPlacementChange={undefined} onProjectClick={undefined} onReviewTurn={undefined}
            onLatestReviewTurn={undefined} onAdmissionConfirmed={onAdmitted} />
        </aside>
      ) : null}
    </div>
  );
}

function SelectedConversation({
  delegation,
  worktreeLaunch,
  active = true,
  openSideChat,
  sideMove,
  onPlacementChange,
  client,
  thread,
  execution,
  threadInputsAvailable,
  environmentId,
  onConnectProvider,
  onManageAgents,
  onOpenToolSettings,
  onSideChat,
  onManageModels,
  harnesses,
  providerRevision,
  configurationOptions,
  workspaceGrantAt,
  fileAvailability,
  onReviewTurn,
  onLatestReviewTurn,
  onAdmissionConfirmed,
  threads,
  onThreadsChanged,
  projectName,
  localMachine,
  projectChoices,
  onProjectClick,
  projectChangeUnavailableReason,
  draftHandoff,
  browserDraft,
  imageDraft,
  providerReady = true,
}: Props) {
  // The current local history owner is composed with turn execution. Do not issue
  // unsupported history requests or fabricate an empty saved transcript.
  const showAgentSelection = execution.available && thread.status === "active";
  const agent = useDesktopHarnessSelection(client, thread, environmentId, showAgentSelection, providerRevision);
  const selectedHarness = agent.selection?.selection;
  const routeUnavailable = agent.state === "ready"
    ? selectedHarness && sideMove
      ? "Use Native to move a queued message into this chat."
      : agent.reason
    : agent.state === "loading"
      ? "Loading the saved agent selection…"
      : "The saved agent selection is unavailable.";
  // The current local history owner is composed with turn execution. Do not issue
  // unsupported history requests or fabricate an empty saved transcript.
  const cloud = useDesktopWorkerHost("local", thread.workspaceId, thread.id, active);
  const scope = useContext(DesktopThreadDraftContext);
  const session = scope?.threadId === thread.id && scope.workspaceId === thread.workspaceId ? scope : null;
  const [launch, setLaunch] = useState<LocalLaunch>();
  const pending = session?.launches.get(session.key);
  const conversation = useDesktopConversation(
    client,
    thread,
    execution.available,
    receipt => {
      // Arm only a fresh human send in this view. Opening a saved question
      // or switching the signed-in Cloud account must never start work.
      const { text, images } = receipt.userMessage.type === "user_message" ? receipt.userMessage.content : {};
      const tasks = typeof text === "string" &&
        (images == null || (Array.isArray(images) && images.length === 0)) &&
        !receipt.clientRequestId.startsWith("agent-report-") && childChatRequest(text);
      if (tasks && !thread.parentThreadId && receipt.turn.threadId === thread.id && (receipt.run.mode === "auto_edit" || isDeviceChat(receipt.run.harnessSelection?.selection)) &&
          cloud?.workspaceId && !selectedHarness && !sideMove) {
        const { owner, workspaceId } = cloud;
        const requestId = crypto.randomUUID();
        const previous = session?.launches.get(session.key);
        const ticket = previous?.admission.turn.id === receipt.turn.id ? previous :
          { admission: receipt, ...tasks, owner, workspaceId, requestId };
        session?.launches.set(session.key, ticket);
        setLaunch(ticket);
      } else {
        session?.launches.delete(session.key);
        setLaunch(undefined);
      }
      onAdmissionConfirmed?.(receipt);
    },
    agent.refresh,
  );
  const latestReviewTurn = useMemo(() => {
    for (let index = conversation.admissions.length - 1; index >= 0; index--) {
      const { turn, run } = conversation.admissions[index]!;
      const saved = conversation.projections[turn.id];
      if (!saved?.terminal || saved.executionCapability === "conversation") continue;
      return { workspaceId: run.workspaceId, threadId: turn.threadId, turnId: turn.id, terminalState: saved.terminal.state };
    }
    return null;
  }, [conversation.admissions, conversation.projections]);
  useEffect(() => {
    if (active && conversation.historyReady && !conversation.hasNewerPages) onLatestReviewTurn?.(latestReviewTurn);
  }, [active, conversation.historyReady, conversation.hasNewerPages, latestReviewTurn, onLatestReviewTurn]);
  const imagePreviews = useDesktopImagePreviews(
    client,
    conversation.messages,
  );
  const admission = conversation.admissions.at(-1);
  const projection = admission
    ? conversation.projections[admission.turn.id]
    : null;
  const latest = conversation.activeProjection;
  const buildReply = admission?.run.mode === "auto_edit" && admission.run.workspaceId === thread.workspaceId &&
    admission.turn.threadId === thread.id && latest?.turnId === admission.turn.id &&
    latest.runtimeAttempt?.threadId === thread.id && latest.runtimeAttempt.runAttemptId === admission.runAttemptId &&
    latest.terminal?.state === "completed" && !latest.recovery && !latest.pendingApproval &&
    !conversation.interrupting && !conversation.outgoing && !conversation.continuationError &&
    (!conversation.reviewRetry || conversation.reviewRetry.turnId === admission.turn.id)
    ? latest.assistantText || latest.terminal.content : undefined;
  const pendingApproval =
    !conversation.loading &&
    !conversation.hasNewerPages &&
    projection?.pendingApproval;
  const isApprovalVisible = Boolean(
    active && execution.available && admission && projection && pendingApproval,
  );
  // A remount may observe the same in-memory pair, never authorize another launch.
  const resumed = !launch && pending && pending.owner === cloud?.owner && pending.workspaceId === cloud.workspaceId
    ? pending : undefined;
  const terminal = pending && conversation.projections[pending.admission.turn.id]?.terminal;
  useEffect(() => {
    if (terminal && session && session.launches.get(session.key) === pending) session.launches.delete(session.key);
  }, [terminal, session, pending]);
  const localPeer = useDesktopLocalPeer(client, thread, workspaceGrantAt, environmentId,
    active && showAgentSelection && providerReady && !sideMove, launch ?? resumed, onThreadsChanged, !!resumed);
  const localChats = useLocalChats(active ? thread : null, threads, execution.available ? localPeer?.stopChat : undefined);
  const reportIds = useMemo(() => new Map(conversation.admissions.map(item =>
    [item.userMessage.id, item.clientRequestId])), [conversation.admissions]);
  const workerHost = cloud && { ...cloud, reportIds, localPeer };
  const questionVisible = active && execution.available && !conversation.loading &&
    !conversation.hasNewerPages && hasPendingQuestion(projection);
  const composerHidden = isApprovalVisible || (questionVisible && !hasPendingChatExchange(projection));
  const comparison = useContext(PreviewComparison);
  const preview = browserDraft && comparison?.item;
  const unavailableReason =
    (preview?.phase === "starting" ? "Waiting for the first preview screenshot…" : undefined) ??
    projectChangeUnavailableReason ?? (thread.status === "archived"
      ? "Unarchive this task before sending a message."
      : !execution.available
        ? execution.reason
        : conversation.submissionUnavailableReason ??
          (agent.changing ? "Saving the agent selection…" : undefined) ??
          agent.changeError ?? routeUnavailable ?? undefined);

  const inputs = useDesktopThreadInputs({
    client, thread, conversation, openSideChat,
    enabled: threadInputsAvailable && showAgentSelection && !admission?.run.harnessSelection?.selection,
    editable: !selectedHarness && active && !composerHidden && !unavailableReason && !conversation.interrupting &&
      !conversation.pendingConfiguration && !conversation.activeProjection?.recovery,
  });

  // Internal read-only execution is not a user choice of Plan mode.
  const lastInput = conversation.admissions.filter(item =>
    !item.clientRequestId.startsWith("agent-report-") &&
    !item.clientRequestId.startsWith("local-child-") &&
    !isDeviceChat(item.run.harnessSelection?.selection)).at(-1);
  const admittedConfiguration =
    lastInput?.userMessage.type === "user_message" &&
    lastInput.userMessage.content &&
    typeof lastInput.userMessage.content === "object" &&
    !Array.isArray(lastInput.userMessage.content)
      ? LocalTurnConfigurationSchema.safeParse(
          lastInput.userMessage.content.configuration,
        )
      : null;
  const initialConfiguration = admittedConfiguration?.success
    ? admittedConfiguration.data
    : null;
  const draft = useDesktopThreadComposerDraft({
    workspaceId: thread.workspaceId,
    threadId: thread.id,
    initialConfiguration,
    configurationOptions,
    handoff: draftHandoff,
  });
  const sharePrompt = useMemo(() => {
    const { input, goal } = draft.value;
    if (!selectedHarness) return input;
    try {
      return desktopDraftPrompt(goal ? "Task goal\n" + goal + "\n\n" + input : input, browserDraft?.entries ?? []);
    } catch {
      // The composer validates annotation budgets and reports the exact error on Send.
      return input;
    }
  }, [draft.value.input, draft.value.goal, browserDraft?.entries, selectedHarness]);
  const sharing = useLocalAgentReview({
    client, thread, selection: agent.selection, admission, prompt: sharePrompt, draft: draft.value.input,
    completed: Boolean(admission && latest?.turnId === admission.turn.id &&
      latest.runtimeAttempt?.runAttemptId === admission.runAttemptId && latest.terminal?.state === "completed" &&
      !latest.recovery && !conversation.hasNewerPages),
    answer: latest?.assistantText || latest?.terminal?.content,
    busy: !active || conversation.executionActive || conversation.loading || conversation.deliveryPending,
  });
  const workspaceControlsReason = projectChangeUnavailableReason ??
    (!providerReady ? "Reconnect Desktop before changing projects."
      : conversation.executionActive || isApprovalVisible
        ? "Stop the current task before changing projects."
        : conversation.deliveryPending || conversation.pendingConfiguration
          ? "Confirm the current message's delivery before changing projects."
          : conversation.loading || !conversation.historyReady || conversation.historyError || conversation.hasNewerPages
            ? "Load the latest saved conversation before changing projects."
            : undefined);
  const worktreeCommand = isWorktreeCommand(draft.value.input);
  const readyForWorktree = active && !composerHidden && !workspaceControlsReason && !unavailableReason &&
    !sideMove && !imageDraft.isReading && !imageDraft.attachments.length && !browserDraft?.entries.length;
  const worktreeView = useRef({ draft: draft.value, readyForWorktree, providerRevision, selection: agent.selection });
  useLayoutEffect(() => {
    worktreeView.current = { draft: draft.value, readyForWorktree, providerRevision, selection: agent.selection };
    return () => { worktreeView.current.readyForWorktree = false; };
  }, [draft.value, readyForWorktree, providerRevision, agent.selection]);
  const projectChangeReason = workspaceControlsReason ??
    (draft.value.input.length > 0 || draft.value.mcpTools !== undefined || draft.value.configuration.contextAction || draft.value.goal || imageDraft.attachments.length > 0 || imageDraft.isReading
      ? "Send or clear your draft before changing projects."
      : undefined);
  const projectChoice = useRef({ reason: projectChangeReason, onProjectClick });
  projectChoice.current = { reason: projectChangeReason, onProjectClick };
  const [showProjectChangeNotice, setShowProjectChangeNotice] = useState(false);
  const chooseProject = () => {
    const current = projectChoice.current;
    if (current.reason) {
      setShowProjectChangeNotice(true);
      return;
    }
    setShowProjectChangeNotice(false);
    current.onProjectClick?.();
  };
  const review = useCompletedTurnReview(
    projection ?? null,
    admission?.userMessage.id ?? null,
  );
  const messages = useMemo(() => convertConversationHistoryMessages(projectConversationHistoryMessages(
    conversation.messages.map((message) => {
      const metadata = message.data?.metadata;
      if (metadata?.imageAttachments === undefined) return message;
      const imageAttachments = (imagePreviews.referencesByMessage.get(message.id) ?? []).map((source) => ({
        ...source.reference, src: source.token,
      }));
      return { ...message, data: { metadata: { ...metadata, imageAttachments } } };
    }),
  )), [conversation.messages, imagePreviews.referencesByMessage]);
  const bounds = useMemo(() => {
    const lastUsers = new Map(conversation.messagesWindow?.lastUserByTurn.map((last) => [last.turnId, last.itemId]));
    return Object.fromEntries(conversation.admissions.flatMap((item) => {
      const lastUserMessageId = lastUsers.get(item.turn.id);
      return lastUserMessageId ? [[item.turn.id, { rootUserMessageId: item.userMessage.id, lastUserMessageId }]] : [];
    }));
  }, [conversation.admissions, conversation.messagesWindow]);
  const conversationTurns = useMemo(() => buildConversationTurns(messages), [messages]);
  const entries = useMemo(() => buildChatEntries(conversationTurns, conversation.projections,
    conversation.activeProjection?.turnId ?? null, bounds),
  [conversationTurns, conversation.projections, conversation.activeProjection?.turnId, bounds]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastEntry = entries.at(-1);
  const [sendError, setSendError] = useState<string | null>(null);
  useChatAutoScroll({ activeRun: conversation.executionActive,
    latestMessageKey: conversation.outgoing ? conversation.outgoing.clientRequestId : lastEntry ? lastEntry.kind === "message" ? lastEntry.message.id : lastEntry.key : null,
    lifecycleSequence: conversation.activeProjection?.lastSequence ?? 0,
    placeholderVisible: conversation.loading,
    scopeKey: `${thread.workspaceId}:${workspaceGrantAt}:${thread.id}`,
    scrollRef, historyNavigation: conversation.historyNavigation });
  const showHeroComposer = !conversation.outgoing && !conversation.initialLoading &&
    !conversation.hasNewerPages && !conversation.firstPage && entries.length === 0;
  const recovery = conversation.historyError || conversation.deliveryError ? {
    label: conversation.deliveryError ? "Check message delivery" : "Retry loading chat",
    retry: conversation.reload,
  } : undefined;
  const reader = useDesktopSavedRead();
  const unavailableArtifact = async (): Promise<never> => {
    throw new Error("This environment does not provide this saved artifact.");
  };
  return (
    <CloudWorkerHost.Provider value={workerHost}><ChatInterfaceView
      localReportIds={reportIds}
      localReportPeer={localPeer}
      sidebarChatId={thread.id}
      renderTurnSupplement={preview && "turnId" in preview
        ? projection => projection.turnId === preview.turnId && <PreviewComparisonResult projection={projection} draft={imageDraft} />
        : undefined}
      onArtifactOpen={active ? reader?.open : undefined}
      ref={scrollRef}
      summaryActive={active && !sideMove}
      workspaceId={thread.workspaceId}
      threadId={thread.id}
      runAttemptId={admission?.runAttemptId ?? null}
      projectName={projectName}
      onNoProject={projectChangeReason ? undefined : projectChoices?.onNoProject}
      showProjectChip={false}
      onProjectClick={onProjectClick ? chooseProject : undefined}
      outgoingMessage={conversation.outgoing ?? undefined}
      showHeroComposer={showHeroComposer}
      showSessionPlaceholder={conversation.initialLoading}
      placeholderError={
        conversation.historyError
          ? {
              message: "Saved chat could not be loaded.",
              remediation: "Reload saved history to continue.",
              actionLabel: "Reload saved history",
              onOpen: conversation.reload,
            }
          : null
      }
      continuation={
        conversation.continuation === "reconnecting" ||
        conversation.continuation === "stopped"
          ? { status: conversation.continuation, onRetry: conversation.retry }
          : null
      }
      canStopPendingTurn={conversation.canStop}
      renderComposer={(layout) => (
        <TurnControls client={client} scope={active && execution.available && conversation.executionActive &&
          !conversation.interrupting && admission?.run.mode === "auto_edit" && projection &&
          projection.turnId === admission.turn.id && !projection.terminal && !projection.recovery ? {
            workspaceId: admission.run.workspaceId, threadId: admission.run.threadId,
            runId: admission.run.id, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
          } : null}>
          {showProjectChangeNotice && projectChangeReason ? (
            <ChatErrorNotice
              message={projectChangeReason}
              remediation="Your current conversation and draft have been kept."
              actionLabel=""
            />
          ) : null}
          {conversation.loading && !conversation.outgoing ? <span className="sr-only" role="status">Reading saved conversation</span> : null}
          {worktreeCommand && worktreeLaunch && <p role="status" className="px-3 py-1 text-xs text-zinc-400">
            {worktreeLaunch.parent
              ? "Review this task and the selected model. Send starts a Native Build here with Ask Always. It can edit this worktree and incur provider charges."
              : "Send creates a separate worktree from the current commit. Review the task there and press Send to start a Build."}
          </p>}
          {sendError && <ChatErrorNotice message={sendError} remediation="Your draft has been kept." actionLabel="" />}
          {!showHeroComposer && conversation.reviewUnconfirmed && (
            <ChatErrorNotice
              message="The turn finished, but the next review hasn’t appeared."
              remediation="Check saved history for results before requesting another review."
              actionLabel="Reload saved history"
              onOpen={conversation.reload}
            />
          )}
          {!showHeroComposer && conversation.deliveryError ? (
            <ChatErrorNotice
              message="Message delivery could not be confirmed."
              remediation="Your draft has been kept. Read saved history to confirm delivery before changing it."
              actionLabel="Reload saved history"
              onOpen={conversation.reload}
            />
          ) : null}
          {conversation.continuation === "reconnecting" || conversation.continuation === "stopped" ? (
            <ConversationContinuationNotice
              status={conversation.continuation}
              error={conversation.continuationError}
              onRetry={conversation.retry}
            />
          ) : null}
          {isApprovalVisible && admission && projection && pendingApproval ? (
            <DesktopApproval
              key={`${admission.turn.id}:${admission.runAttemptId}:${pendingApproval.approvalId}`}
              client={client}
              admission={admission}
              projection={projection}
              canStop={conversation.canStop}
              onStop={conversation.stop}
              refresh={conversation.retry}
            />
          ) : null}
          {questionVisible &&
            <QuestionDock workerHost={workerHost} localPeer={localPeer} client={client} projection={projection}
              onStop={conversation.canStop ? conversation.stop : undefined}
              canRespond={() => active && !conversation.interrupting && !conversation.hasNewerPages} />}
          {delegation && active && <DesktopLocalDelegation controls={delegation} thread={thread}
            draft={draft.value} disabled={workspaceControlsReason ?? (imageDraft.isReading ? "Wait for attachments." : undefined)} />}
          <div hidden={composerHidden}>
            {browserDraft && <PreviewComparisonStatus
              canStart={active && !conversation.executionActive && !unavailableReason && !conversation.deliveryError} />}
            {inputs.panel}
            {sharing.panel}
            <DesktopComposer
              buildReview={admission && buildReply && !sideMove && agent.state === "ready" && !selectedHarness && !unavailableReason ? {
                turnId: admission.turn.id, reply: buildReply, retry: conversation.reviewRetry,
                send: (prompt, route) => {
                  setSendError(null);
                  return conversation.submit(prompt, { mode: "plan", productMode: "ask_always", contextAction: "clear" },
                    route, { environmentId: agent.selection.environmentId, selectionRevision: agent.selection.revision, selection: null },
                    undefined, undefined, [], admission.turn.id).catch((error: unknown) => {
                      setSendError(error instanceof Error ? error.message : "Could not send the review.");
                      return false;
                    });
                },
              } : undefined}
              localChats={localChats}
              canFollowUp={inputs.canFollowUp}
              workspaceBar={layout === "hero" ? (
                <DesktopComposerWorkspaceBar
                  localMachine={localMachine}
                  active={active}
                  onPlacementChange={onPlacementChange}
                  scopeKey={`${thread.workspaceId}:${workspaceGrantAt}:${thread.id}`}
                  projectName={projectName}
                  choices={projectChoices}
                  onChooseProject={onProjectClick ? chooseProject : undefined}
                  projectUnavailableReason={projectChangeReason}
                  disabledReason={workspaceControlsReason}
                  recovery={recovery}
                />
              ) : undefined}
              layout={layout}
              isHidden={!active || composerHidden}
              viewActive={active}
              agent={showAgentSelection ? agent : undefined}
              pairUnavailable={thread.parentThreadId || sideMove ? "Start chats from an independent project chat."
                : !localPeer ? "Reconnect the local workspace to start chats."
                : !cloud?.workspaceId ? "Link this project to a single Cloud workspace to start chats." : undefined}
              deliveryPending={conversation.deliveryPending}
              recoveredPrompt={conversation.recoveredPrompt}
              client={client}
              workspaceId={thread.workspaceId}
              grantedAt={workspaceGrantAt}
              fileAvailability={fileAvailability}
              threadId={thread.id}
              draft={draft}
              imageDraft={imageDraft}
              browserDraft={browserDraft}
              providerReady={providerReady}
              busy={execution.available && conversation.executionActive}
              onCloudReport={active && !sideMove && !composerHidden && !conversation.interrupting && preview?.phase !== "ready" &&
                !conversation.deliveryError && !unavailableReason && agent.state === "ready" && !agent.selection.selection
                ? async (text, requestId, provider, device) => {
                  const confirmed = await conversation.submit(text, { mode: "plan", productMode: "ask_always" }, provider, {
                    environmentId: agent.selection.environmentId,
                    selectionRevision: agent.selection.revision,
                    selection: device ?? null,
                  }, undefined, undefined, [], undefined, undefined, requestId);
                  if (!confirmed) throw new Error("Waiting for the local chat to accept the Cloud report.");
                } : undefined}
              submissionUnavailableReason={unavailableReason ?? (sharing.blocked ? "Confirm what to share before sending." : undefined)}
              onSubmit={(prompt, configuration, provider, images, delivery, draftImageIds, device, reviewers) => {
                if (unavailableReason || agent.state !== "ready" || sharing.blocked) return Promise.resolve(false);
                if (device && (!cloud?.workspaceId || thread.parentThreadId || sideMove || delivery ||
                    agent.selection.selection || !localPeer || !childChatRequest(prompt))) return Promise.resolve(false);
                if (worktreeCommand || isWorktreeCommand(prompt)) {
                  setSendError(null);
                  const agentScope = agent.selection;
                  const launch = worktreeLaunch;
                  return sendWorktree({
                    client, thread, draft: draft.value, readDraft: () => worktreeView.current.draft,
                    prompt, configuration, provider, agent: agentScope, options: configurationOptions,
                    textOnly: !images?.length && !draftImageIds?.length && !delivery,
                    launch: readyForWorktree && launch ? {
                      ...launch,
                      current: () => launch.current() && worktreeView.current.readyForWorktree &&
                        worktreeView.current.providerRevision === providerRevision && worktreeView.current.selection === agentScope,
                    } : undefined,
                    submit: (task, build, route) => {
                      if (draft.outstanding) draft.outstanding.current = { sent: task, raw: prompt, annotationIds: [] };
                      return conversation.submit(task, build, route, {
                        environmentId: agentScope.environmentId, selectionRevision: agentScope.revision, selection: null,
                      });
                    },
                  }).catch((error: unknown) => {
                    setSendError(error instanceof WorktreeBlocked
                      ? error.message : "Could not verify the launch. Check project access and saved history.");
                    return false;
                  });
                }
                if (delivery) return provider && !selectedHarness
                  ? inputs.submit(delivery, prompt, configuration, provider, images)
                  : Promise.resolve(false);
                setSendError(null);
                const reviewed = sharing.preparePrompt(prompt);
                if ((sharing.panel || sharing.resolveTargets) && prompt !== sharePrompt)
                  return Promise.resolve(false);
                const targets = reviewers ?? sharing.resolveTargets?.();
                sideMove?.setMoving(true);
                if (reviewed !== prompt && draft.outstanding)
                  draft.outstanding.current = { sent: reviewed, raw: draft.value.input,
                    annotationIds: draft.outstanding.current?.annotationIds ?? [] };
                return conversation.submit(reviewed, configuration, provider, {
                  environmentId: agent.selection.environmentId,
                  selectionRevision: agent.selection.revision,
                  selection: device ?? agent.selection.selection,
                }, images, sideMove?.source, draftImageIds, undefined, targets).catch((error: unknown) => {
                  // The welcome composer unmounts on send. Keep a rejection with its thread.
                  setSendError(error instanceof Error ? error.message : "Could not send the message.");
                  return false;
                }).finally(() => sideMove?.setMoving(false));
              }}
              onStop={
                !composerHidden && conversation.canStop
                  ? conversation.stop
                  : undefined
              }
              onConnectProvider={onConnectProvider}
              onManageAgents={onManageAgents}
              onSideChat={onSideChat}
              onOpenToolSettings={onOpenToolSettings}
              onManageModels={onManageModels}
              harnesses={harnesses}
              providerRevision={providerRevision}
              configurationOptions={configurationOptions}
              initialConfiguration={initialConfiguration}
              pendingConfiguration={conversation.pendingConfiguration}
              pendingSelection={conversation.pendingSelection}
              contextBudget={projection?.contextBudget ?? null}
              usage={projection?.usage ?? null}
            />
          </div>
        </TurnControls>
      )}
      debugPanel={
        <>
          {conversation.historicalReplayError ? (
            <ChatErrorNotice
              message={conversation.historicalReplayError}
              remediation="An earlier turn's workflow is unavailable; the current turn continues independently."
              actionLabel="Reload saved history"
              onOpen={conversation.reload}
            />
          ) : null}
          {imagePreviews.error ? (
            <ChatErrorNotice
              message={imagePreviews.error}
              remediation="Retry the authenticated saved image read. Saved references remain unchanged."
              actionLabel="Retry images"
              onOpen={imagePreviews.retry}
            />
          ) : null}
          {conversation.firstPage ? (
            <ChatErrorNotice
              message="Earlier saved messages are available."
              remediation="Load the preceding bounded message window. Older Turn pages remain available through the same history reader."
              actionLabel="Earlier messages"
              onOpen={conversation.firstPage}
            />
          ) : null}
          {conversation.hasNewerPages ? (
            <ChatErrorNotice
              message="Showing earlier conversation."
              remediation="Load the next bounded window, or return to the latest saved messages."
              actionLabel={conversation.nextPage ? "Newer messages" : "Latest messages"}
              onOpen={conversation.nextPage ?? conversation.reload}
            />
          ) : null}
          {conversation.hasNewerPages && conversation.nextPage ? (
            <ChatErrorNotice message="Return to the current task." remediation="Load a fresh canonical tail snapshot."
              actionLabel="Latest messages" onOpen={conversation.reload} />
          ) : null}
        </>
      }
      resolveHydratedImageSource={imagePreviews.resolveSource}
      loadArtifactContent={undefined}
      chatEntries={entries}
      hydrationStatus={
        conversation.loading
          ? "loading"
          : conversation.historyError
            ? "failed"
            : entries.length
              ? "readable"
              : "empty"
      }
      hydrationError={null}
      retryHydration={conversation.reload}
      messageMetadataById={{}}
      modeLabel={
        initialConfiguration?.mode === "build"
          ? "Build"
          : initialConfiguration?.mode === "plan"
            ? "Plan"
            : "Mode unavailable"
      }
      resolveModelLabel={String}
      snapshots={{}}
      artifacts={{}}
      loadChangedFileDiff={unavailableArtifact}
      selectPromptArtifactReview={() => {}}
      selectCanonicalTurnReview={({ turnId }) => {
        const selected = conversation.admissions.find(
          (item) => item.turn.id === turnId,
        );
        const terminal =
          selected && conversation.projections[selected.turn.id]?.terminal;
        if (selected && terminal && onReviewTurn)
          onReviewTurn({
            workspaceId: selected.run.workspaceId,
            threadId: selected.turn.threadId,
            turnId: selected.turn.id,
            terminalState: terminal.state,
          });
      }}
      terminalViewModel={null}
      terminalReviewFiles={review.files}
      terminalTurnDiff={projection?.turnDiff ?? null}
      loadArtifactChangedFileDiff={unavailableArtifact}
      loadCompletedTurnFileDiff={review.loadFileDiff}
      completedTurnReview={review}
      lifecycleProjection={projection ?? null}
      renderSubagents={(saved, showActivity) => {
        const parent = conversation.admissions.find((item) => item.turn.id === saved.turnId);
        if (!active || !parent || saved.nativeSubagentSpawnWorkerId !== parent.run.workerId ||
            saved.runtimeAttempt?.runAttemptId !== parent.runAttemptId ||
            saved.runtimeAttempt.threadId !== parent.turn.threadId ||
            parent.run.harnessSelection?.selection != null ||
            parent.userMessage.type !== "user_message" || parent.userMessage.content.harnessSelection !== undefined)
          return null;
        return (
          <LocalSubagentInspector
            key={parent.runAttemptId}
            showActivity={showActivity}
            messages={saved.localAgentMessages}
            actions={saved.localWorkerActions}
            parentEnded={Boolean(saved.terminal)}
            client={client}
            scope={{
              workspaceId: parent.run.workspaceId, threadId: parent.turn.threadId,
              runId: parent.run.id, turnId: parent.turn.id, runAttemptId: parent.runAttemptId,
            }}
            renderApproval={({ scope, projection, refresh, stop }) => (
              <DesktopApproval
                client={client}
                admission={{
                  turn: { id: scope.turnId, threadId: scope.threadId },
                  run: { userId: parent.run.userId }, runAttemptId: scope.runAttemptId,
                }}
                projection={projection}
                refresh={refresh}
                onStop={stop}
                canStop
              />
            )}
          />
        );
      }}
      pendingWorkflow={conversation.awaitingActiveReplay}
    /></CloudWorkerHost.Provider>
  );
}
