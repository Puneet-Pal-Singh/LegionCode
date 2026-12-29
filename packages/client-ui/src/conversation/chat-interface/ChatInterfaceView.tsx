import { useThreadNavigation } from "../../navigation/ThreadNavigation.js";
import { hasDeliveredAnswer } from "../workflow/workflowPresentation.js";
import { PrivateRecovery } from "../../workspace/PrivateRecovery.js";
import { useSummaryConversation } from "../../workspace/SummaryContent.js";
import { HandoffHistory, readHandoffHistory } from "../../harness/handoffHistory.js";
import type { ComposerWorkspaceBarProps } from "../ComposerWorkspaceBar.js";
import { useDevicePreference } from "../../settings/devicePreferences.js";
import {
  ChatErrorNotice,
  type ChatErrorNoticeProps,
} from "../ChatErrorNotice.js";
import { collectLifecycleTurnDiffFiles } from "@legioncode/sdk";
import type { ChatMessageProps } from "../ChatMessage.js";
import type { ChatMessageMetadata } from "../chat-message/types.js";

import { conversationDateMarkers } from "./conversationDateMarkers.js";
import { Fragment, forwardRef, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { warmMarkdown } from "../../DeferredMarkdown.js";
import {
  ConversationNoticeMarker,
  ConversationTimeMarker,
  ConversationTerminalMarker,
} from "../workflow/ConversationMarker.js";

import type {
  DiffContent,
  FileStatus,
  PromptArtifactReviewSource,
} from "@repo/shared-types";
import { buildLifecycleMessageMetadata } from "./messageMetadata.js";
import type { LifecycleTerminalViewModel } from "./LifecycleTerminalTypes.js";
import type { TurnDiffPayload } from "@legioncode/sdk";
import type { EditArtifactIdentity } from "@repo/shared-types";
import type { HostedReceiptProjection, LifecycleProjection } from "@legioncode/sdk";
import { formatCost, formatTokenCount } from "../context/context-format.js";
import { buildLifecycleTerminalViewModel } from "./LifecycleTerminalViewModel.js";
import { workspaceSnapshotNotice } from "./workspace-snapshot-status.js";
import {
  useCompletedTurnReview,
  type CompletedTurnReview,
} from "./useCompletedTurnReview.js";
import { ChatImageGallery } from "../ChatImageGallery.js";
import { MessageContent } from "../chat-message/MessageContent.js";
import { ChatMessage } from "../ChatMessage.js";
import { getVisibleMessageContent } from "../AssistantMessageParts.js";
import type { LocalPeer } from "../hosted/cloudDispatch.js";
import { ConversationChats, StartedChats } from "../chat-message/StartedChats.js";
import { ChatSources } from "../chat-message/ChatLink.js";
import { AgentReport, reportSource } from "../chat-message/AgentReport.js";
import { CloudWorkerHost } from "../hosted/CloudWorkers.js";
import { ChangedFilesCard } from "../chat-message/ChangedFilesCard.js";
import { HookAuditAction } from "../chat-message/MessageActions.js";
import { WorkflowImageRow } from "../workflow/WorkflowImageRow.js";
import { lifecyclePhaseLabel } from "@legioncode/sdk";
import { CanonicalWorkflowSurface, type TurnDisclosure } from "../workflow/CanonicalWorkflowSurface.js";
import { PendingWorkflowSurface } from "../workflow/PendingWorkflowSurface.js";
import {
  resolveChangedFilesSummary,
  resolveTerminalChangedFilesSummary,
} from "./changedFiles.js";
import { isRepresentedByWorkflow, type ChatInterfaceEntry } from "./chatEntries.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";
import { ChevronDown, Cloud, Folder } from "lucide-react";

export interface ChatInterfaceViewProps {
  summaryActive?: boolean;
  localReportIds?: ReadonlyMap<string, string>;
  localReportPeer?: LocalPeer;
  sidebarChatId?: string;
  workspaceId: string | null;
  threadId: string | null;
  runAttemptId: string | null;
  artifactIdentity?: EditArtifactIdentity | null;
  showHeroComposer: boolean;
  /** Transient presentation only. Excluded from history, editing and agent handoffs. */
  outgoingMessage?: {
    clientRequestId: string;
    prompt: string;
    images?: readonly { dataUrl: string; mediaType: string; name: string }[];
    stream: LifecycleProjection | null;
  };
  onNoProject?: () => void;
  showProjectChip?: boolean;
  cloudSetup?: boolean;
  projectName?: string;
  onProjectClick?: () => void;
  projectUnavailableReason?: string;
  showSessionPlaceholder: boolean;
  placeholderError?: ChatErrorNoticeProps | null;
  continuation?: {
    status: "reconnecting" | "stopped";
    onRetry: () => void;
  } | null;
  canStopPendingTurn?: boolean;
  composerShowsResumeNotice?: boolean;
  /** Local-only output. It never becomes part of the saved or shared transcript. */
  renderTurnSupplement?: (projection: LifecycleProjection) => ReactNode;
  renderComposer: (layout: "docked" | "hero") => ReactNode;
  debugPanel?: ReactNode;
  resolveHydratedImageSource: ChatMessageProps["resolveHydratedImageSource"];
  loadArtifactContent: ChatMessageProps["loadArtifactContent"];
  chatEntries: ChatInterfaceEntry[];
  hydrationStatus:
    | "readable"
    | "empty"
    | "partial"
    | "recovery-required"
    | "failed"
    | "cancelled"
    | "loading"
    | "idle";
  hydrationError: string | null;
  retryHydration?: () => void;
  messageMetadataById: Record<string, ChatMessageMetadata>;
  modeLabel: string;
  resolveModelLabel: (modelId: string) => string;
  onArtifactOpen?: ArtifactOpenHandler;
  onReviewOpen?: () => void;
  snapshots: Record<string, FileStatus[]>;
  artifacts: Record<string, PromptArtifactReviewSource>;
  loadChangedFileDiff: (
    messageId: string,
    file: FileStatus,
  ) => Promise<DiffContent>;
  selectPromptArtifactReview: (
    artifactId: string,
    messageId?: string,
    identity?: EditArtifactIdentity,
  ) => void;
  selectCanonicalTurnReview: (source: {
    readonly turnId: string;
    readonly files: FileStatus[];
    readonly loadFileDiff: (file: FileStatus) => Promise<DiffContent>;
    readonly error: string | null;
  }) => void;
  terminalViewModel: LifecycleTerminalViewModel | null;
  terminalReviewFiles: FileStatus[];
  terminalTurnDiff: TurnDiffPayload | null;
  loadArtifactChangedFileDiff: (
    artifactId: string,
    file: FileStatus,
  ) => Promise<DiffContent>;
  loadCompletedTurnFileDiff: (file: FileStatus) => Promise<DiffContent>;
  completedTurnReview: CompletedTurnReview;
  lifecycleProjection: LifecycleProjection | null;
  hostedReceipt?: HostedReceiptProjection | null;
  onUserMessageEdit?: (turnId: string, content: string) => Promise<boolean>;
  onCompact?: () => void;
  pendingWorkflow: boolean;
}

export const ChatInterfaceView = forwardRef<
  HTMLDivElement,
  ChatInterfaceViewProps
>(function ChatInterfaceView(props, scrollRef) {
  useSummaryConversation(props.summaryActive === false ? null : props);
  const handoffHistory = useMemo(() => {
    const { chatEntries, hydrationStatus } = props;
    return () => hydrationStatus === "readable" || hydrationStatus === "partial"
      ? readHandoffHistory(chatEntries) : [];
  }, [props.chatEntries, props.hydrationStatus]);
  const navigation = useThreadNavigation();
  const { sidebarChatId, hydrationStatus, chatEntries } = props;
  const directoryRevision = useMemo(() => chatEntries.reduce((count, entry) =>
    count + (entry.projection?.items.filter(item => item.request?.form?.chatExchange?.action === "start_child_chats" &&
      item.request.state === "answered").length ?? 0), props.localReportIds?.size ?? 0), [chatEntries, props.localReportIds]);
  useEffect(() => {
    if (!navigation || !sidebarChatId || hydrationStatus === "loading") return;
    const replies = navigation.replies;
    replies.delete(sidebarChatId);
    if (hydrationStatus !== "readable" && hydrationStatus !== "partial") return;
    const last = chatEntries.at(-1);
    if (!last) return;
    const answer = readHandoffHistory([last]).find(message => message.role === "assistant");
    if (!answer) return;
    if (replies.size >= 64) replies.delete(replies.keys().next().value!);
    replies.set(sidebarChatId, answer.text.trim().slice(0, 240).replace(/\s+/gu, " "));
  }, [navigation, sidebarChatId, hydrationStatus, chatEntries]);
  const preparingTranscript = props.hydrationStatus === "loading" || props.canStopPendingTurn;
  useEffect(() => {
    if (preparingTranscript) warmMarkdown();
  }, [preparingTranscript]);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--lc-color-background)]"
      data-thread-surface={props.threadId ?? undefined}
    >
      {props.lifecycleProjection ? (
        <span data-testid="lifecycle-terminal-settled" className="sr-only">
          {props.lifecycleProjection.recovery ? "Recovery required" : lifecyclePhaseLabel(props.lifecycleProjection.phase, props.lifecycleProjection.items)}
        </span>
      ) : null}
      <div
        ref={scrollRef}
        data-transcript={!props.showHeroComposer || undefined}
        onScroll={({ currentTarget }) => {
          // An inactive scroll timeline can retain the previous thread's fade.
          const top = Math.max(0, Math.min(64, currentTarget.scrollTop));
          currentTarget.style.setProperty("--lc-transcript-edge", top + "px");
        }}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4"
      >
        {props.showHeroComposer ? (
          <HeroComposer
            cloudSetup={props.cloudSetup}
            projectName={props.projectName}
            onNoProject={props.onNoProject}
            onProjectClick={props.onProjectClick}
            projectUnavailableReason={props.projectUnavailableReason}
            showProjectChip={props.showProjectChip}
          >
            <HandoffHistory.Provider value={handoffHistory}>{props.renderComposer("hero")}</HandoffHistory.Provider>
          </HeroComposer>
        ) : (
          <div className="mx-auto lc-chat-width space-y-5 sm:space-y-6">
            {props.showSessionPlaceholder ? (
              <div className="space-y-3">
                {props.placeholderError ? (
                  <ChatErrorNotice {...props.placeholderError} />
                ) : null}
                <span role="status" className="sr-only">Loading conversation</span>
                {props.continuation?.status === "stopped" ? (
                  <div
                    role="status"
                    className="flex items-center gap-3 text-sm text-zinc-400"
                  >
                    <span>Live updates stopped.</span>
                    <button
                      type="button"
                      onClick={props.continuation.onRetry}
                      className="text-zinc-200 underline underline-offset-2 hover:text-white"
                    >
                      Retry updates
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {props.hydrationStatus === "recovery-required" ||
            props.hydrationStatus === "failed" ||
            props.hydrationStatus === "partial" ? (
              <div
                role="alert"
                data-testid="chat-history-state"
                className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
              >
                <span>
                  {props.hydrationStatus === "partial"
                    ? "Some saved messages could not be loaded."
                    : props.hydrationStatus === "recovery-required"
                      ? "Saved history needs recovery before it can be read."
                      : "Saved history could not be loaded."}
                  {props.hydrationError ? ` ${props.hydrationError}` : ""}
                </span>
                {props.retryHydration ? (
                  <button
                    type="button"
                    onClick={props.retryHydration}
                    className="shrink-0 rounded-md border border-amber-200/30 px-3 py-1.5 font-medium hover:bg-amber-500/15"
                  >
                    Retry history
                  </button>
                ) : null}
              </div>
            ) : null}
            {props.debugPanel}
            {!props.showSessionPlaceholder || props.chatEntries.length > 0 ? (
              <ChatSources revision={directoryRevision} peer={props.localReportPeer && (
                Array.from(props.localReportIds?.values() ?? []).some(id => id.startsWith("agent-report-thr_")) ||
                props.chatEntries.some(entry => entry.projection?.items.some(item => item.request?.form?.chatExchange))
              ) ? props.localReportPeer : undefined}>
                <Transcript {...props} />
              </ChatSources>
            ) : null}
          </div>
        )}
      </div>
      {props.showHeroComposer ? null : (
        <div className="shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-4">
          <div className="mx-auto lc-chat-width">
            <HandoffHistory.Provider value={handoffHistory}>{props.renderComposer("docked")}</HandoffHistory.Provider>
          </div>
        </div>
      )}
    </div>
  );
});

function Transcript(props: ChatInterfaceViewProps) {
  const workerHost = useContext(CloudWorkerHost);
  const showTimeMarkers = useDevicePreference("showTimeMarkers");
  const expandWorkflow = useDevicePreference("expandWorkflow");
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // A steer inserts a message inside a turn. Every slice shares the original
  // turn's control. A queued prompt accepted as a new turn gets its own.
  const disclosure = useMemo(() => {
    // Reuse controls for settled slices without retaining old live projections.
    const controls = new WeakMap<LifecycleProjection, { head: TurnDisclosure; tail: TurnDisclosure }>();
    return (projection: LifecycleProjection, first: boolean) => {
      let pair = controls.get(projection);
      if (!pair) {
        const { turnId } = projection;
        const expanded = overrides.get(turnId) ?? expandWorkflow;
        const onToggle = () => setOverrides(current => new Map(current).set(turnId, !expanded));
        pair = { head: { first: true, expanded, onToggle }, tail: { first: false, expanded, onToggle } };
        controls.set(projection, pair);
      }
      return first ? pair.head : pair.tail;
    };
  }, [overrides, expandWorkflow]);
  const dateMarkers = useMemo(
    () => showTimeMarkers ? conversationDateMarkers(props.chatEntries) : null,
    [showTimeMarkers, props.chatEntries],
  );
  return (
    <>
      {props.chatEntries.map((entry) => {
        if (entry.kind === "workflow") {
          return (
            <TurnWorkflowEntry
              key={entry.key}
              turnDisclosure={entry.activityStart === undefined ? undefined : disclosure(entry.projection, false)}
              entry={entry}
              props={props}
            />
          );
        }
        // Hosted history exposes clientMessageId as the message ID. Local
        // history uses the persisted item ID paired with its admission.
        const sender = entry.message.role === "user" &&
          reportSource((props.localReportIds ?? workerHost?.reportIds)?.get(entry.message.id) ?? entry.message.id);
        const hasArtifacts = Boolean(entry.message.toolInvocations?.length);
        const changes = resolveMessageChangedFilesSummary(props, entry.message.id);
        return (
          <Fragment key={entry.message.id}>
            {entry.precedingActivity && entry.projection ? (
              <CanonicalWorkflowSurface
                projection={entry.projection}
                turnDisclosure={disclosure(entry.projection, Boolean(entry.firstActivitySlice))}
                precedingActivity={entry.precedingActivity}
                live={false}
                onArtifactOpen={props.onArtifactOpen}
              />
            ) : null}
            {dateMarkers?.has(entry.message.id) ? (
              <ConversationTimeMarker at={entry.message.createdAt} />
            ) : null}
            {sender ? <AgentReport sender={sender} text={getVisibleMessageContent(entry.message)} /> : <ChatMessage
              resolveHydratedImageSource={props.resolveHydratedImageSource}
              loadArtifactContent={hasArtifacts ? props.loadArtifactContent : undefined}
              message={entry.message}
              metadata={props.messageMetadataById[entry.message.id]}
              onArtifactOpen={entry.message.role === "assistant" ? props.onArtifactOpen : undefined}
              onReviewOpen={changes ? props.onReviewOpen : undefined}
              changedFilesSummary={changes}
              hookAudits={entry.projection?.hookAudits}
              onEdit={resolveUserMessageEdit(props, entry)}
              historyStatus={entry.historyStatus}
            />}
          </Fragment>
        );
      })}
      <ConversationChats entries={props.chatEntries} />
      {props.outgoingMessage ? (
        <OutgoingMessage key={props.outgoingMessage.clientRequestId} message={props.outgoingMessage} host={props} />
      ) : props.pendingWorkflow && !props.lifecycleProjection?.recovery &&
        !props.chatEntries.some(entry => entry.kind === "workflow" && !entry.projection.terminal &&
          entry.turnId === props.lifecycleProjection?.turnId) ? (
        <PendingWorkflowSurface />
      ) : null}
    </>
  );
}

function OutgoingMessage({ message, host }: {
  message: NonNullable<ChatInterfaceViewProps["outgoingMessage"]>;
  host: ChatInterfaceViewProps;
}) {
  const { prompt, images, stream } = message;
  const sender = reportSource(message.clientRequestId);
  return <>
    {sender ? <AgentReport sender={sender} text={prompt} /> : <div className="ml-auto flex w-fit max-w-[92%] flex-col items-end gap-2 sm:max-w-[62%]">
      {images?.length ? <ChatImageGallery className="justify-end" images={images.map((image, index) => ({
        id: String(index), name: image.name, mediaType: image.mediaType, src: image.dataUrl,
      }))} /> : null}
      <MessageContent content={prompt} isUser />
    </div>}
    {stream ? (
      <TurnWorkflowEntry props={host} entry={{ kind: "workflow", key: stream.turnId, turnId: stream.turnId, projection: stream }} />
    ) : host.pendingWorkflow && !host.lifecycleProjection?.recovery ? <PendingWorkflowSurface /> : null}
  </>;
}

function resolveUserMessageEdit(
  props: ChatInterfaceViewProps,
  entry: Extract<ChatInterfaceEntry, { kind: "message" }>,
) {
  const hasContinuationTarget = entry.editTargetTurnId !== undefined;
  if (
    props.showSessionPlaceholder ||
    !props.onUserMessageEdit ||
    entry.editUnavailable ||
    entry.message.role !== "user" ||
    entry.historyStatus === "revised" ||
    (hasContinuationTarget
      ? !entry.editTargetTerminal
      : !entry.projection?.terminal ||
        (entry.projection.terminal.state !== "interrupted" &&
          entry.projection.terminal.state !== "failed"))
  ) {
    return undefined;
  }
  const turnId = entry.editTargetTurnId ?? entry.projection?.turnId;
  if (!turnId) return undefined;
  return (content: string) => props.onUserMessageEdit!(turnId, content);
}

function TurnWorkflowEntry({
  entry,
  props,
  turnDisclosure,
}: {
  turnDisclosure?: TurnDisclosure;
  entry: Extract<ChatInterfaceEntry, { kind: "workflow" }>;
  props: ChatInterfaceViewProps;
}) {
  const turnId = entry.projection.turnId;
  const surfaceId = props.threadId
    ? `thread-${props.threadId}-turn-${turnId}`
    : null;
  const isCurrentTurn = props.lifecycleProjection?.turnId === turnId;
  const terminal = entry.projection.terminal;
  // Web can already expose the current interruption next to its resume control.
  const snapshotNotice = isCurrentTurn && props.composerShowsResumeNotice && terminal?.state === "interrupted"
    ? null : workspaceSnapshotNotice(entry.projection);
  const terminalViewModel = useMemo(
    () => buildLifecycleTerminalViewModel(entry.projection),
    [entry.projection],
  );
  const fallback = entry.assistantMessage
    ? props.messageMetadataById[entry.assistantMessage.id]
    : undefined;
  const { resolveModelLabel, modeLabel } = props;
  const metadata = useMemo(
    () => terminalViewModel || entry.projection.assistantText
      ? buildLifecycleMessageMetadata(entry.projection, fallback, resolveModelLabel, modeLabel)
      : undefined,
    [terminalViewModel, entry.projection, fallback, resolveModelLabel, modeLabel],
  );
  const continuationStartedAt = entry.projection.continuationOfTurnId
    ? parseValidTimestamp(entry.projection.startedAt)
    : null;
  return (
    <section
      data-testid={surfaceId ?? undefined}
      data-thread-id={props.threadId ?? undefined}
      data-workspace-id={props.workspaceId ?? undefined}
      data-turn-id={turnId}
      data-run-attempt-id={
        surfaceId && isCurrentTurn
          ? (props.runAttemptId ?? undefined)
          : undefined
      }
      className="space-y-3"
    >
      {entry.workflowHistory?.length ? (
        <div
          aria-label={`Earlier workflow activity (${entry.workflowHistory.length} attempts)`}
          className="space-y-5"
        >
          <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
            Earlier workflow activity
          </p>
          {entry.workflowHistory.map((historicalEntry) => (
            <TurnWorkflowEntry
              key={historicalEntry.key}
              entry={historicalEntry}
              props={props}
            />
          ))}
        </div>
      ) : null}
      {continuationStartedAt ? (
        <div className="my-2 flex items-center justify-center gap-3 text-xs text-zinc-500">
          <span aria-hidden="true" className="h-px flex-1 bg-zinc-800" />
          <time dateTime={continuationStartedAt}>
            {formatContinuationTimestamp(continuationStartedAt)}
          </time>
          <span aria-hidden="true" className="h-px flex-1 bg-zinc-800" />
        </div>
      ) : null}
      <CanonicalWorkflowSurface
        live={(isCurrentTurn || props.outgoingMessage?.stream === entry.projection) &&
          !props.lifecycleProjection?.recovery && props.continuation?.status !== "stopped"}
        activityStart={entry.activityStart}
        turnDisclosure={turnDisclosure}
        imageActivity={entry.processedAttachmentInput && (
          <WorkflowImageRow
            message={entry.processedAttachmentInput}
            resolveHydratedImageSource={props.resolveHydratedImageSource}
          />
        )}
        projection={entry.projection}
        onArtifactOpen={props.onArtifactOpen}
      />
      {terminal?.state !== "completed" &&
      entry.projection.assistantText.trim() ? (
        <ChatMessage
          streaming={!terminal}
          message={{
            id: `canonical-assistant:${turnId}`,
            role: "assistant",
            content: entry.projection.assistantText,
          }}
          metadata={metadata}
          onArtifactOpen={props.onArtifactOpen}
          onReviewOpen={props.onReviewOpen}
          hookAudits={entry.projection.hookAudits}
          resolveHydratedImageSource={props.resolveHydratedImageSource}
          loadArtifactContent={props.loadArtifactContent}
        />
      ) : null}
      {terminal?.errorCode ? (
        <span
          data-testid={surfaceId ? `${surfaceId}-terminal-error` : undefined}
          data-error-code={terminal.errorCode}
          className="sr-only"
        >
          {terminal.errorCode}
        </span>
      ) : null}
      {terminalViewModel ? (
        <div data-testid={surfaceId ? `${surfaceId}-final` : undefined}>
          <TerminalMessage
            {...props}
            terminalViewModel={terminalViewModel}
            savedAnswer={entry.assistantMessage}
            includeCurrentTurnReview={isCurrentTurn}
            projection={entry.projection}
            hookAudits={entry.projection.hookAudits}
            metadata={metadata}
          />
          {isCurrentTurn && props.hostedReceipt && terminal?.eventId === props.hostedReceipt.terminalEventId &&
            props.hostedReceipt.scope.turnId === turnId && props.hostedReceipt.scope.threadId === props.threadId &&
            props.hostedReceipt.scope.runAttemptId === props.runAttemptId &&
            <ProviderReceipts receipt={props.hostedReceipt} interrupted={terminal.state === "interrupted"} />}
          {props.renderTurnSupplement?.(entry.projection)}
          {snapshotNotice ? <ConversationNoticeMarker message={snapshotNotice} /> : null}
        </div>
      ) : null}
    </section>
  );
}

function ProviderReceipts({ receipt, interrupted }: { receipt: HostedReceiptProjection; interrupted: boolean }) {
  if ("error" in receipt) {
    return <p role="status" className="mt-2 text-xs text-amber-600 dark:text-amber-400">
      Separate provider receipts are unavailable. {receipt.error === "limit_exceeded"
        ? "This run exceeds the receipt limit."
        : receipt.error === "invalid_measurement" ? "A receipt contained an invalid measurement." : "The receipts could not be read. Reopen the chat to check again."}
    </p>;
  }
  if (receipt.summary === null) {
    return <p role="status" className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
      No separate provider receipts are available. Any additional usage or cost is unknown.
    </p>;
  }
  const { receiptCount, promptTokens, completionTokens, cachedInputTokens, cacheWriteTokens, reasoningTokens, costUsd } = receipt.summary;
  const tokens = (value: number | null) => value === null ? "Unknown" : formatTokenCount(value);
  const cost = costUsd === null ? "Unknown" : costUsd > 0 && costUsd < 0.0001 ? "<$0.0001" : formatCost(costUsd);
  return <details className="mt-2 text-xs leading-5 text-zinc-600 dark:text-zinc-400">
    <summary className="cursor-pointer">
      Measured provider receipts ({receiptCount}) · {tokens(promptTokens)} input · {tokens(completionTokens)} output
      {interrupted && <span className="block">
        These receipts may cover only part of this interrupted turn. Any additional usage or cost is unknown.
      </span>}
    </summary>
    <p>Cache read: {tokens(cachedInputTokens)} · Cache write: {tokens(cacheWriteTokens)} · Reasoning: {tokens(reasoningTokens)}</p>
    <p>Receipt cost: {cost}. These measurements may already be included in reported usage.</p>
  </details>;
}

function parseValidTimestamp(value: string | null): string | null {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

let continuationFormatter: Intl.DateTimeFormat | undefined;
function formatContinuationTimestamp(value: string): string {
  continuationFormatter ??= new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return continuationFormatter.format(new Date(value));
}

function resolveMessageChangedFilesSummary(
  props: ChatInterfaceViewProps,
  messageId: string,
) {
  return resolveChangedFilesSummary({
    messageId,
    snapshots: props.snapshots,
    artifacts: props.artifacts,
    loadFileDiff: (file) => props.loadChangedFileDiff(messageId, file),
    onPromptArtifactReview: (artifactId) => {
      props.selectPromptArtifactReview(
        artifactId,
        messageId,
        props.artifactIdentity ?? undefined,
      );
      props.onReviewOpen?.();
    },
  });
}

function TerminalMessage(
  props: ChatInterfaceViewProps & {
    terminalViewModel: LifecycleTerminalViewModel;
    savedAnswer?: ChatMessageProps["message"];
    includeCurrentTurnReview: boolean;
    projection: LifecycleProjection;
    hookAudits: LifecycleProjection["hookAudits"];
    metadata?: ChatMessageMetadata;
  },
) {
  const terminal = props.terminalViewModel;
  const completedTurnReview = useCompletedTurnReview(props.projection, null);
  const saved = props.savedAnswer;
  const invocations = saved?.toolInvocations?.length && saved.content.trim() === terminal.content.trim() &&
    isRepresentedByWorkflow(saved, props.projection)
    ? saved.toolInvocations : undefined;
  const message = useMemo(
    () => ({ id: terminal.id, role: "assistant" as const, content: terminal.content, toolInvocations: invocations }),
    [terminal.id, terminal.content, invocations],
  );

  const openCanonicalTurnReview = () => {
    if (!completedTurnReview.turnId) return;
    props.selectCanonicalTurnReview({
      turnId: completedTurnReview.turnId,
      files: completedTurnReview.files,
      loadFileDiff: completedTurnReview.loadFileDiff,
      error: completedTurnReview.error,
    });
    props.onReviewOpen?.();
  };

  if (terminal.state !== "completed") {
    // Keep specific recovery information even when an answer was delivered.
    const redundant = hasDeliveredAnswer(props.projection) && (
      terminal.content.trim() === "The request could not be completed." ||
      terminal.content.trim() === props.projection.assistantText.trim()
    );
    return (
      <>
        {terminal.state !== "interrupted" && !redundant ? (
          <ConversationTerminalMarker interrupted={false} content={terminal.content} />
        ) : null}
        {props.projection.terminal?.state === "failed" && props.projection.executionCapability === "repository" &&
          props.projection.runtimeAttempt && props.sidebarChatId && (
            <PrivateRecovery key={JSON.stringify([props.projection.turnId, props.projection.runtimeAttempt.runAttemptId])}
              sessionId={props.sidebarChatId} turnId={props.projection.turnId} attempt={props.projection.runtimeAttempt} />
          )}
        <StartedChats projection={props.projection} />
        {!props.projection.assistantText.trim() && props.hookAudits.length > 0 ? (
          <div className="flex"><HookAuditAction audits={props.hookAudits} /></div>
        ) : null}
        {completedTurnReview.turnId && !completedTurnReview.error && completedTurnReview.files.length > 0 ? (
          <ChangedFilesCard
            files={completedTurnReview.files}
            loadFileDiff={completedTurnReview.loadFileDiff}
            onReviewOpen={openCanonicalTurnReview}
          />
        ) : null}
      </>
    );
  }

  return (
    <ChatMessage
      message={message}
      chatLinks={<StartedChats projection={props.projection} />}
      loadArtifactContent={props.loadArtifactContent}
      onArtifactOpen={props.onArtifactOpen}
      changedFilesSummary={
        props.projection.workspaceSnapshotState === "unavailable"
          ? undefined
          : props.includeCurrentTurnReview
            ? resolveTerminalChangedFilesSummary({
                terminalViewModel: terminal,
                files: props.terminalReviewFiles,
                turnDiff: props.terminalTurnDiff,
                loadCanonicalFileDiff: !completedTurnReview.error && completedTurnReview.turnId &&
                  props.terminalTurnDiff === props.projection.turnDiff ? completedTurnReview.loadFileDiff : undefined,
                loadArtifactFileDiff: (_artifactId, file) =>
                  props.loadCompletedTurnFileDiff(file),
                onPromptArtifactReview: (artifactId) => {
                  props.selectPromptArtifactReview(
                    artifactId,
                    undefined,
                    props.artifactIdentity ?? undefined,
                  );
                  props.onReviewOpen?.();
                },
                onReviewOpen: openCanonicalTurnReview,
              })
            : resolveTerminalChangedFilesSummary({
                terminalViewModel: terminal,
                files: completedTurnReview.turnId && !completedTurnReview.error
                  ? completedTurnReview.files : collectLifecycleTurnDiffFiles(props.projection),
                turnDiff: props.projection.turnDiff,
                loadCanonicalFileDiff: completedTurnReview.turnId && !completedTurnReview.error
                  ? completedTurnReview.loadFileDiff : undefined,
                loadArtifactFileDiff: (artifactId, file) =>
                  props.loadArtifactChangedFileDiff(artifactId, file),
                onPromptArtifactReview: (artifactId) => {
                  props.selectPromptArtifactReview(
                    artifactId,
                    undefined,
                    props.artifactIdentity ?? undefined,
                  );
                  props.onReviewOpen?.();
                },
                onReviewOpen: openCanonicalTurnReview,
              })
      }
      hookAudits={props.hookAudits}
      metadata={props.metadata}
    />
  );
}

export function HeroComposer({
  children,
  cloudSetup,
  projectName,
  renderProjectTrigger,
  onProjectClick,
  projectUnavailableReason,
  onNoProject,
  showProjectChip = true,
}: {
  children: ReactNode;
  cloudSetup?: boolean;
  projectName?: string;
  renderProjectTrigger?: ComposerWorkspaceBarProps["renderProjectTrigger"];
  onProjectClick?: () => void;
  projectUnavailableReason?: string;
  onNoProject?: () => void;
  showProjectChip?: boolean;
}) {
  const projectTrigger = projectName ? (
    <button
      type="button"
      onClick={onProjectClick}
      disabled={(!onProjectClick && !renderProjectTrigger) || Boolean(projectUnavailableReason)}
      title={projectUnavailableReason}
      className="inline-flex min-w-0 max-w-full items-center gap-2 transition hover:text-zinc-100"
      aria-label={`Change project from ${projectName}`}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{projectName}?</span>
      <ChevronDown size={22} className="shrink-0" aria-hidden="true" />
    </button>
  ) : null;
  return (
    <div className="lc-composer-hero mx-auto flex min-h-full min-w-0 w-full lc-chat-width justify-center">
      <div className="min-w-0 w-full">
        {cloudSetup ? <div className="mb-6 text-center">
          <Cloud className="mx-auto mb-4 rounded-2xl bg-sky-500/15 p-3 text-sky-400" size={64} strokeWidth={1.4} />
          <h1 className="text-2xl font-medium tracking-tight">Cloud environment setup</h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-zinc-400">The agent checks the selected repositories and available resources, then drafts an install script and startup instructions for your review.</p>
        </div> : <h1 className="lc-composer-hero-heading text-center">
          What should we build{projectName ? " in " : "?"}
          {renderProjectTrigger && projectTrigger ? renderProjectTrigger(projectTrigger) : projectTrigger}
        </h1>}
        {!cloudSetup && projectName && onNoProject && <div className="-mt-2 mb-4 text-center text-sm text-zinc-400">
          or <button type="button" className="hover:text-zinc-100" onClick={onNoProject}>start without a project</button>
        </div>}
        {projectName && showProjectChip ? (
          <div className="mb-4 flex justify-center">
            <button
              type="button"
              onClick={onProjectClick}
              disabled={!onProjectClick || Boolean(projectUnavailableReason)}
              title={projectUnavailableReason}
              className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg bg-zinc-900 px-3 py-2 text-sm text-zinc-200 transition hover:bg-zinc-800"
            >
              <Folder size={15} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{projectName}</span>
              <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}
