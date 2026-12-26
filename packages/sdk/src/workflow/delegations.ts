import type { LifecycleEvent, ObservedDelegation } from "@repo/platform-protocol";

export interface WorkflowDelegation extends Readonly<Omit<ObservedDelegation, "reportedReply" | "inspection">> {
  readonly runAttemptId: LifecycleEvent["runAttemptId"];
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly lastSequence: number;
  readonly replies: readonly NonNullable<ObservedDelegation["reportedReply"]>[];
  readonly inspections?: readonly NonNullable<ObservedDelegation["inspection"]>[];
  readonly parentEnded?: boolean;
  readonly omittedReplies?: number;
}

const replyLimit = 16;

function unfinished(status: WorkflowDelegation["status"]) {
  return status === "working" || status === "unknown";
}

function closeInspections(history: WorkflowDelegation["inspections"]) {
  return history?.map(item => item.state === "running"
    ? { ...item, state: "interrupted" as const } : item);
}

export function observeDelegation(
  reports: readonly WorkflowDelegation[] = [],
  event: Extract<LifecycleEvent, { type: "delegation.observed" }>,
): readonly WorkflowDelegation[] {
  const { reportedReply, inspection, ...data } = event.payload;
  const previous = reports.find(report => report.runAttemptId === event.runAttemptId &&
    report.delegationId === data.delegationId);
  if (previous && previous.lastSequence >= event.sequence) return reports;

  const replies = previous?.replies ?? [];
  const appendReply = reportedReply && !replies.some(reply => reply.id === reportedReply.id);
  const history = previous?.inspections ?? [];
  const inspections = !inspection ? history : history.some(item => item.id === inspection.id)
    ? history.map(item => item.id === inspection.id && item.state === "running" ? inspection : item)
    : [...history, inspection].slice(-16);
  const status = previous && (!unfinished(previous.status) || data.status === "unknown")
    ? previous.status : data.status;
  const report: WorkflowDelegation = {
    ...data,
    runAttemptId: event.runAttemptId,
    firstObservedAt: previous?.firstObservedAt ?? event.createdAt,
    lastObservedAt: event.createdAt,
    lastSequence: event.sequence,
    status,
    cloudTask: data.cloudTask ?? previous?.cloudTask,
    inspections: unfinished(status) ? inspections : closeInspections(inspections),
    reportedModel: data.reportedModel ?? previous?.reportedModel ?? null,
    reportedAgentPath: data.reportedAgentPath ?? previous?.reportedAgentPath,
    reportedReasoningEffort: data.reportedReasoningEffort ?? previous?.reportedReasoningEffort,
    omittedReplies: (previous?.omittedReplies ?? 0) + (appendReply && replies.length === replyLimit ? 1 : 0),
    replies: appendReply ? [...replies, reportedReply].slice(-replyLimit) : replies,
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
          inspections: closeInspections(report.inspections),
          lastObservedAt: event.createdAt, lastSequence: event.sequence }
      : report);
}
