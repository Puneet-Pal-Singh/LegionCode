import type { BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  ConversationContinuationNotice,
  ClientShellLoading,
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
  type AppServerClient,
  buildConversationTurns,
  projectConversationHistoryMessages,
} from "@legioncode/sdk";
import type { HarnessKind, Thread, TurnAdmission } from "@repo/platform-protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { DesktopApproval } from "./DesktopApproval";
import { useQueueSideChat } from "./useQueueSideChat";
import { useDesktopThreadInputs, type OpenSideChat } from "./useDesktopThreadInputs";
import { DesktopComposer } from "./DesktopComposer";
import { DesktopComposerWorkspaceBar } from "./DesktopComposerWorkspaceBar";
import {
  useDesktopImagePreviews,
} from "./useDesktopImagePreviews";
import { useDesktopHarnessSelection } from "./useDesktopHarnessSelection";
import { useDesktopConversation } from "./useDesktopConversation";
import type { DesktopSavedReviewTurn } from "./useDesktopSavedReviewSelection";
import { useDesktopThreadComposerDraft, type DesktopComposerDraftHandoff } from "./useDesktopComposerDraft";

export type DesktopExecutionAvailability =
  | { available: true }
  | { available: false; reason: string };

interface Props {
  active?: boolean;
  onThreadsChanged?: () => void;
  openSideChat?: OpenSideChat;
  beforeSideSend?: () => Promise<boolean>;
  onPlacementChange?: (placement: "local" | "cloud") => void;
  client: AppServerClient;
  thread: Thread;
  execution: DesktopExecutionAvailability;
  threadInputsAvailable: boolean;
  environmentId: string | null;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onManageModels: () => void;
  harnesses?: readonly ModelPickerHarness[];
  providerRevision: number;
  configurationOptions: LocalTurnConfigurationOptions | null;
  workspaceGrantAt: string;
  fileAvailability: { available: true } | { available: false; reason: string };
  projectName?: string;
  localMachine: import("@legioncode/client-ui").ComposerWorkspaceBarProps["localMachine"];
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

const harnessNames: Record<HarnessKind, string> = {
  codex: "Codex",
  opencode: "OpenCode",
  claude: "Claude Code",
};

export function DesktopConversation(props: Props) {
  return (
    <ConversationPair
      key={`${props.thread.workspaceId}:${props.workspaceGrantAt}:${props.thread.id}`}
      {...props}
    />
  );
}

function ConversationPair(props: Props) {
  const { open, side, close, imageDraft, beforeSend, moving } = useQueueSideChat(props);
  const [hidden, setHidden] = useState(false);
  const visible = Boolean(side && !hidden);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1" inert={visible}>
        <SelectedConversation {...props} openSideChat={side ? undefined : open}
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
          {beforeSend && (
            <p role="status" className="px-5 pb-2 text-xs leading-5 text-[var(--lc-color-text-secondary)]">
              This message stays in the original queue until you send it here. It may start there first.
            </p>
          )}
          <SelectedConversation {...props} beforeSideSend={beforeSend} thread={side.thread} imageDraft={imageDraft} active={props.active !== false && visible}
            draftHandoff={side.handoff} browserDraft={undefined}
            onPlacementChange={undefined} onProjectClick={undefined} onReviewTurn={undefined}
            onLatestReviewTurn={undefined} onAdmissionConfirmed={props.onThreadsChanged} />
        </aside>
      ) : null}
    </div>
  );
}

function SelectedConversation({
  active = true,
  openSideChat,
  beforeSideSend,
  onPlacementChange,
  client,
  thread,
  execution,
  threadInputsAvailable,
  environmentId,
  onConnectProvider,
  onManageAgents,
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
  const agent = useDesktopHarnessSelection(client, thread, environmentId, showAgentSelection);
  const selectedHarness = agent.selection?.selection;
  const routeUnavailable = agent.state === "ready"
    ? selectedHarness && `${harnessNames[selectedHarness.harness]} is unavailable for Local execution.`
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
  const pendingApproval =
    !conversation.loading &&
    !conversation.hasNewerPages &&
    projection?.pendingApproval;
  const isApprovalVisible = Boolean(
    active && execution.available && admission && projection && pendingApproval,
  );
  const unavailableReason =
    projectChangeUnavailableReason ?? (thread.status === "archived"
      ? "Unarchive this task before sending a message."
      : !execution.available
        ? execution.reason
        : conversation.submissionUnavailableReason ??
          (agent.changing ? "Saving the agent selection…" : undefined) ??
          routeUnavailable ?? undefined);

  const inputs = useDesktopThreadInputs({
    client, thread, conversation, openSideChat,
    enabled: threadInputsAvailable && showAgentSelection,
    editable: active && !isApprovalVisible && !unavailableReason && !conversation.interrupting &&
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
  const workspaceControlsReason = projectChangeUnavailableReason ??
    (!providerReady ? "Reconnect Desktop before changing projects."
      : conversation.executionActive || isApprovalVisible
        ? "Stop the current task before changing projects."
        : conversation.deliveryPending || conversation.pendingConfiguration
          ? "Confirm the current message's delivery before changing projects."
          : conversation.loading || !conversation.historyReady || conversation.historyError || conversation.hasNewerPages
            ? "Load the latest saved conversation before changing projects."
            : undefined);
  const projectChangeReason = workspaceControlsReason ??
    (draft.value.input.length > 0 || imageDraft.attachments.length > 0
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
    conversation.messages.map((message) => ({ ...message, data: { metadata: {
      ...message.data?.metadata,
      imageAttachments: (imagePreviews.referencesByMessage.get(message.id) ?? []).map((source) => ({
        ...source.reference, src: source.token,
      })),
    } } })),
  )), [conversation.messages, imagePreviews.referencesByMessage]);
  const bounds = useMemo(() => {
    const lastUsers = new Map(conversation.messagesWindow?.lastUserByTurn.map((last) => [last.turnId, last.itemId]));
    return Object.fromEntries(conversation.admissions.flatMap((item) => {
      const lastUserMessageId = lastUsers.get(item.turn.id);
      return lastUserMessageId ? [[item.turn.id, { rootUserMessageId: item.userMessage.id, lastUserMessageId }]] : [];
    }));
  }, [conversation.admissions, conversation.messagesWindow]);
  const entries = useMemo(() => buildChatEntries(buildConversationTurns(messages), conversation.projections,
    conversation.activeProjection?.turnId ?? null, bounds),
  [messages, conversation.projections, conversation.activeProjection?.turnId, bounds]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastEntry = entries.at(-1);
  useChatAutoScroll({ activeRun: conversation.executionActive,
    latestMessageKey: lastEntry ? lastEntry.kind === "message" ? lastEntry.message.id : lastEntry.key : null,
    lifecycleSequence: conversation.activeProjection?.lastSequence ?? 0,
    placeholderVisible: conversation.loading,
    scopeKey: `${thread.workspaceId}:${workspaceGrantAt}:${thread.id}`,
    scrollRef, historyNavigation: conversation.historyNavigation });
  const showHeroComposer = !conversation.initialLoading &&
    !conversation.hasNewerPages && !conversation.firstPage && entries.length === 0;
  const recovery = conversation.historyError || conversation.deliveryError ? {
    label: conversation.deliveryError ? "Check message delivery" : "Retry loading chat",
    retry: conversation.reload,
  } : undefined;
  const unavailableArtifact = async (): Promise<never> => {
    throw new Error("This environment does not provide this saved artifact.");
  };
  return (
    <ChatInterfaceView
      ref={scrollRef}
      workspaceId={thread.workspaceId}
      threadId={thread.id}
      runAttemptId={admission?.runAttemptId ?? null}
      projectName={projectName}
      showProjectChip={false}
      onProjectClick={onProjectClick ? chooseProject : undefined}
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
      onStopPendingTurn={conversation.stop}
      renderComposer={(layout) => (
        <>
          {showProjectChangeNotice && projectChangeReason ? (
            <ChatErrorNotice
              message={projectChangeReason}
              remediation="Your current conversation and draft have been kept."
              actionLabel=""
            />
          ) : null}
          {conversation.loading ? (
            <div className="mb-3 [&>.lc-client-screen]:!h-auto [&>.lc-client-screen]:!w-full [&>.lc-client-screen]:!bg-transparent">
              <ClientShellLoading label="Reading saved conversation…" />
            </div>
          ) : null}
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
          <div hidden={isApprovalVisible}>
            {showAgentSelection ? (
              <section aria-label="Agent for the next run" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                <span role="status">
                  {agent.state === "ready"
                    ? selectedHarness
                      ? `${harnessNames[selectedHarness.harness]} · ${selectedHarness.modelId}`
                      : "LegionCode Native"
                    : routeUnavailable}
                </span>
                {agent.state === "ready" && selectedHarness ? (
                  <button type="button" className="rounded border border-zinc-700 px-2 py-1"
                    disabled={agent.changing || conversation.executionActive || conversation.deliveryPending}
                    onClick={() => void agent.selectNative()}>
                    {agent.changing ? "Saving selection…" : "Use LegionCode Native"}
                  </button>
                ) : agent.state === "unavailable" && environmentId !== null ? (
                  <button type="button" className="rounded border border-zinc-700 px-2 py-1" onClick={agent.refresh}>
                    Refresh agent selection
                  </button>
                ) : null}
                {agent.changeError ? <span role="alert">{agent.changeError}</span> : null}
              </section>
            ) : null}
            {inputs.panel}
            <DesktopComposer
              canFollowUp={inputs.canFollowUp}
              workspaceBar={layout === "hero" ? (
                <DesktopComposerWorkspaceBar
                  localMachine={localMachine}
                  active={active}
                  onPlacementChange={onPlacementChange}
                  scopeKey={`${thread.workspaceId}:${workspaceGrantAt}:${thread.id}`}
                  projectName={projectName}
                  onChooseProject={onProjectClick ? chooseProject : undefined}
                  projectUnavailableReason={projectChangeReason}
                  disabledReason={workspaceControlsReason}
                  recovery={recovery}
                />
              ) : undefined}
              layout={layout}
              isHidden={!active || isApprovalVisible}
              viewActive={active}
              showNativeRoute={agent.state === "ready" && !selectedHarness}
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
              submissionUnavailableReason={unavailableReason}
              onSubmit={(prompt, configuration, provider, images, delivery) => {
                if (unavailableReason || agent.state !== "ready") return Promise.resolve(false);
                if (delivery) return inputs.submit(delivery, prompt, configuration, provider, images);
                return conversation.submit(prompt, configuration, provider, {
                  environmentId: agent.selection.environmentId,
                  selectionRevision: agent.selection.revision,
                  selection: agent.selection.selection,
                }, images, beforeSideSend);
              }}
              onStop={
                !isApprovalVisible && conversation.canStop
                  ? conversation.stop
                  : undefined
              }
              onConnectProvider={onConnectProvider}
              onManageAgents={onManageAgents}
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
        </>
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
      resolveModelLabel={(modelId) => modelId}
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
      renderSubagents={(saved) => {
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
    />
  );
}
