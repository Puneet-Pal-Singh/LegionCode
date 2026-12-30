import { isWorktreeCommand, WorktreeBlocked } from "./desktop-worktree-intent";
import { sendWorktree, type WorktreeLaunch } from "./desktop-worktree-launch";
import { DesktopLocalDelegation, type LocalDelegationControls } from "./DesktopLocalDelegation";
import { PreviewComparison, PreviewComparisonResult, PreviewComparisonStatus } from "./DesktopPreviewComparison";
import { TurnControls } from "@legioncode/client-ui";
import { useDesktopSavedRead } from "./DesktopSavedRead";
import { desktopDraftPrompt, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  QuestionDock,
  hasPendingQuestion,
  ConversationContinuationNotice,
  ChatInterfaceView,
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
import type { Thread, TurnAdmission } from "@repo/platform-protocol";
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
import { useDesktopThreadComposerDraft, type DesktopComposerDraftHandoff } from "./useDesktopComposerDraft";

export type DesktopExecutionAvailability =
  | { available: true }
  | { available: false; reason: string };

interface Props {
  delegation?: LocalDelegationControls;
  worktreeLaunch?: WorktreeLaunch;
  active?: boolean;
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
  const conversation = useDesktopConversation(
    client,
    thread,
    execution.available,
    onAdmissionConfirmed,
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
  const questionVisible = active && execution.available && !conversation.loading &&
    !conversation.hasNewerPages && hasPendingQuestion(projection);
  const composerHidden = isApprovalVisible || questionVisible;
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

  const admittedConfiguration =
    admission?.userMessage.type === "user_message" &&
    admission.userMessage.content &&
    typeof admission.userMessage.content === "object" &&
    !Array.isArray(admission.userMessage.content)
      ? LocalTurnConfigurationSchema.safeParse(
          admission.userMessage.content.configuration,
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
    client, thread, selection: agent.selection, admission, prompt: sharePrompt,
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
    <ChatInterfaceView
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
            <QuestionDock client={client} projection={projection}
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
              machineName={localMachine?.name}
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
              submissionUnavailableReason={unavailableReason ?? (sharing.blocked ? "Confirm what to share before sending." : undefined)}
              onSubmit={(prompt, configuration, provider, images, delivery, draftImageIds) => {
                if (unavailableReason || agent.state !== "ready" || sharing.blocked) return Promise.resolve(false);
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
                sideMove?.setMoving(true);
                const reviewed = sharing.preparePrompt(prompt);
                if (sharing.panel && prompt !== sharePrompt)
                  return Promise.resolve(false);
                if (reviewed !== prompt && draft.outstanding)
                  draft.outstanding.current = { sent: reviewed, raw: draft.value.input,
                    annotationIds: draft.outstanding.current?.annotationIds ?? [] };
                return conversation.submit(reviewed, configuration, provider, {
                  environmentId: agent.selection.environmentId,
                  selectionRevision: agent.selection.revision,
                  selection: agent.selection.selection,
                }, images, sideMove?.source, draftImageIds, undefined, sharing.reviewTargets).catch((error: unknown) => {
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
      pendingWorkflow={conversation.awaitingActiveReplay}
    />
  );
}
