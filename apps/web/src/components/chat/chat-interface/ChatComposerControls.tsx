import { useProviderStore } from "../../../hooks/useProviderStore.js";
import { useState, type ReactNode } from "react";
import {
  ChatErrorNotice, cloudRequest, useCloudWorkers,
  ConversationContinuationNotice,
  type ChatErrorNoticeProps,
  type ComposerDelivery,
} from "@legioncode/client-ui";
import type {
  ApprovalDecisionKind,
  ApprovalRequest,
  ProductMode,
  RunMode,
} from "@repo/shared-types";
import type { WorkflowApprovalOption, SubmitLifecycleApprovalRequest } from "@legioncode/sdk";
import type { ProviderId } from "../../../types/provider";
import type { ChatSubmitAttachments } from "@legioncode/client-ui";
import type { ReviewCommentDraft } from "@legioncode/client-ui";
import { ApprovalDock } from "@legioncode/client-ui";
import { WebChatInputBar as ChatInputBar } from "../WebChatInputBar";
import type { ContextBudgetSnapshot, UsageCostSnapshot } from "@legioncode/sdk";

import { buildApprovalCategoryLabel } from "./approvalLabels";

export type ComposerLayout = "docked" | "hero";

interface ChatComposerControlsProps {
  questionVisible: boolean;
  layout: ComposerLayout;
  workspaceBar?: ReactNode;
  error?: ChatErrorNoticeProps | null;
  continuation?: {
    status: "reconnecting" | "stopped";
    error: string | null;
    onRetry: () => void;
  } | null;
  approval: {
    pending: ApprovalRequest | null;
    grantOptions: readonly WorkflowApprovalOption[];
    decisions: ApprovalDecisionKind[];
    busyDecision: ApprovalDecisionKind | null;
    error: string | null;
    workerReview?: import("react").ComponentProps<typeof ApprovalDock>["workerReview"];
    onResolve: (decision: ApprovalDecisionKind, scope?: SubmitLifecycleApprovalRequest["grantScope"], workerReviewId?: string) => Promise<void>;
  };
  input: string;
  onInputChange: (value: string) => void;
  onSubmit: (
    attachments?: ChatSubmitAttachments,
    delivery?: ComposerDelivery,
  ) => Promise<boolean>;
  onFollowUpSubmit?: (
    attachments: ChatSubmitAttachments | undefined,
    delivery: ComposerDelivery,
  ) => Promise<boolean>;
  canResume?: boolean;
  onResume?: () => Promise<boolean>;
  resumeUnavailableMessage?: string | null;
  queuePanel?: ReactNode;
  reviewComments: ReviewCommentDraft[];
  onRemoveReviewComment: (commentId: string) => void;
  reviewCommentError: string | null;
  onStop: () => void;
  canStop: boolean;
  isLoading: boolean;
  sessionId: string;
  runId?: string;
  mode: RunMode;
  onModeChange?: (mode: RunMode) => void;
  hasMessages: boolean;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
  repoTree: Array<{ path: string; type: string; sha: string }>;
  isLoadingRepoTree: boolean;
  repoTreeError?: string | null;
  retryRepoTree?: () => void;
  permissionMode?: ProductMode;
  onPermissionModeChange?: (mode: ProductMode) => void;
  contextBudget?: ContextBudgetSnapshot | null;
  usage?: UsageCostSnapshot | null;
  onCompact?: () => void;
  onContextOpen?: () => void;
}

export function ChatComposerControls(props: ChatComposerControlsProps) {
  const { selectedProviderId, selectedModelId } = useProviderStore(props.runId, props.sessionId);
  const [cloudBlocked, setCloudBlocked] = useState(false);
  const workers = useCloudWorkers(props.input, props.onInputChange, undefined,
    selectedProviderId && selectedModelId ? { providerId: selectedProviderId, modelId: selectedModelId } : undefined);
  const composerHidden = props.questionVisible || Boolean(props.approval.pending);
  const hasAuxiliaryContent = Boolean(
    props.error ||
    props.continuation ||
    props.resumeUnavailableMessage,
  );
  return (
    <div className="min-w-0">
      {hasAuxiliaryContent ? (
        <div className="max-h-[min(25dvh,14rem)] overflow-y-auto overscroll-contain">
          {props.error ? (
            <div className="mb-4 max-h-28 overflow-y-auto">
              <ChatErrorNotice {...props.error} />
            </div>
          ) : null}
          {props.continuation ? (
            <ConversationContinuationNotice {...props.continuation} />
          ) : null}
          {props.resumeUnavailableMessage ? (
            <p
              role="alert"
              className="mb-3 text-right text-xs text-amber-200/90"
            >
              {props.resumeUnavailableMessage}
            </p>
          ) : null}
        </div>
      ) : null}
      {props.approval.pending ? (
        <div className="max-h-[min(50dvh,28rem)] overflow-y-auto overscroll-contain">
          <ApprovalDock
            key={props.approval.pending.actionFingerprint}
            question={props.approval.pending.reason}
            categoryLabel={buildApprovalCategoryLabel(props.approval.pending)}
            title={props.approval.pending.title}
            command={props.approval.pending.command}
            grantOptions={props.approval.grantOptions}
            decisions={props.approval.decisions}
            busyDecision={props.approval.busyDecision}
            error={props.approval.error}
            workerReview={props.approval.workerReview}
            onResolve={props.approval.onResolve}
            onStop={props.onStop}
            canStop={props.canStop}
          />
        </div>
      ) : null}
      <div hidden={composerHidden}>
        {props.layout === "docked" ? props.queuePanel : null}
        {cloudBlocked && cloudRequest(props.input) && <p role="alert" className="mb-2 text-sm text-amber-300">
          Send Cloud commands in an idle project chat without attachments or review comments.
        </p>}
        {workers.panel}
        <ChatInputBar
          composerCommands={workers.command ? [workers.command] : []}
          workspaceBar={props.workspaceBar}
          isHidden={composerHidden}
          input={props.input}
          onChange={props.onInputChange}
          onSubmit={async (attachments, delivery) => {
            setCloudBlocked(false);
            if (workers.review && !delivery && !props.isLoading && !props.reviewComments.length && !attachments?.imageAttachments.length) {
              workers.review(props.mode !== "build");
              return false;
            }
            if (cloudRequest(props.input)) {
              setCloudBlocked(true);
              return false;
            }
            return props.onSubmit(attachments, delivery);
          }}
          onFollowUpSubmit={props.onFollowUpSubmit}
          canResume={props.canResume}
          onResume={props.onResume}
          reviewComments={props.reviewComments}
          onRemoveReviewComment={props.onRemoveReviewComment}
          reviewCommentError={props.reviewCommentError}
          onStop={composerHidden ? undefined : props.onStop}
          canStop={props.canStop}
          isLoading={props.isLoading}
          sessionId={props.sessionId}
          runId={props.runId}
          mode={props.mode}
          onModeChange={props.onModeChange}
          hasMessages={props.hasMessages}
          onModelSelect={props.onModelSelect}
          repoTree={props.repoTree}
          isLoadingRepoTree={props.isLoadingRepoTree}
          repoTreeError={props.repoTreeError}
          retryRepoTree={props.retryRepoTree}
          layout={props.layout}
          contextBudget={props.contextBudget}
          usage={props.usage}
          onCompact={props.onCompact}
          onContextOpen={props.onContextOpen}
          permissionMode={props.permissionMode}
          onPermissionModeChange={props.onPermissionModeChange}
        />
      </div>
    </div>
  );
}
