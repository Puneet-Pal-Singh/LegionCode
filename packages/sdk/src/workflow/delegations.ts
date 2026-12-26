import type { LifecycleEvent, ObservedDelegation } from "@repo/platform-protocol";

export interface WorkflowDelegation extends Readonly<Omit<ObservedDelegation, "reportedReply">> {
  readonly runAttemptId: LifecycleEvent["runAttemptId"];
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly lastSequence: number;
  readonly replies: readonly NonNullable<ObservedDelegation["reportedReply"]>[];
  readonly omittedReplyCount: number;
  readonly recentReplyIds: readonly string[];
  readonly parentEnded?: boolean;
}

const replyLimit = 16;
// Keep replay protection beyond the visible window without retaining reply text.
const replyIdLimit = 256;

function unfinished(status: WorkflowDelegation["status"]) {
  return status === "working" || status === "unknown";
}

export function observeDelegation(
  reports: readonly WorkflowDelegation[] = [],
  event: Extract<LifecycleEvent, { type: "delegation.observed" }>,
): readonly WorkflowDelegation[] {
  const { reportedReply, ...data } = event.payload;
  const previous = reports.find(report => report.runAttemptId === event.runAttemptId &&
    report.delegationId === data.delegationId);
  if (previous && previous.lastSequence >= event.sequence) return reports;

  const replies = previous?.replies ?? [];
  const recentReplyIds = previous?.recentReplyIds ?? [];
  const reply = reportedReply && !recentReplyIds.includes(reportedReply.id) ? reportedReply : undefined;
  const report: WorkflowDelegation = {
    ...data,
    runAttemptId: event.runAttemptId,
    firstObservedAt: previous?.firstObservedAt ?? event.createdAt,
    lastObservedAt: event.createdAt,
    lastSequence: event.sequence,
    status: previous && (!unfinished(previous.status) || data.status === "unknown")
      ? previous.status : data.status,
    reportedModel: data.reportedModel ?? previous?.reportedModel ?? null,
    reportedAgentPath: data.reportedAgentPath ?? previous?.reportedAgentPath,
    reportedReasoningEffort: data.reportedReasoningEffort ?? previous?.reportedReasoningEffort,
    replies: reply ? [...replies, reply].slice(-replyLimit) : replies,
    recentReplyIds: reply ? [...recentReplyIds, reply.id].slice(-replyIdLimit) : recentReplyIds,
    omittedReplyCount: (previous?.omittedReplyCount ?? 0) + (reply && replies.length === replyLimit ? 1 : 0),
    ...(previous?.parentEnded && { parentEnded: true }),
  };
  return previous ? reports.map(item => item === previous ? report : item) : [...reports, report];
}

export function endDelegations(
  reports: readonly WorkflowDelegation[] | undefined,
  event: LifecycleEvent,
  attemptOnly = false,
): readonly WorkflowDelegation[] | undefined {
  return reports?.map(report =>
    unfinished(report.status) && (!attemptOnly || report.runAttemptId === event.runAttemptId)
      ? { ...report, status: "interrupted", parentEnded: true,
          lastObservedAt: event.createdAt, lastSequence: event.sequence }
      : report);
}
