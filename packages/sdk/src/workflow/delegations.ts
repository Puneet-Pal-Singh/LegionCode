import type { LifecycleEvent, ObservedDelegation } from "@repo/platform-protocol";

export interface WorkflowDelegation extends Readonly<Omit<ObservedDelegation, "reportedReply" | "inspection">> {
  readonly runAttemptId: LifecycleEvent["runAttemptId"];
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly lastSequence: number;
  readonly replies: readonly (NonNullable<ObservedDelegation["reportedReply"]> & {
    readonly childTurnId?: string;
    readonly cloudTask?: string;
  })[];
  readonly inspections?: readonly NonNullable<ObservedDelegation["inspection"]>[];
  readonly retiredChildTurnIds?: readonly string[];
  readonly attemptEnded?: boolean;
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

  if (previous?.attemptEnded || previous?.parentEnded) return reports;
  if (previous && (previous.provider !== data.provider ||
      previous.providerChildId !== data.providerChildId)) return reports;

  // Retain retired identities in the projection so a delayed start cannot
  // resurrect an earlier turn after replay or a reconnect.
  const { childTurnId, childTurnStarted } = data;
  const retired = previous?.retiredChildTurnIds ?? [];
  if (childTurnStarted) {
    if (!childTurnId || data.status !== "working" || data.provider === "opencode" ||
        childTurnId === previous?.childTurnId || retired.includes(childTurnId)) return reports;
  } else if (previous) {
    // The first scoped observation can arrive before a start notification.
    // It may identify an unfinished worker, never replace a known turn.
    if (previous.childTurnId !== childTurnId &&
        (previous.childTurnId !== undefined || !unfinished(previous.status))) return reports;
    if (!unfinished(previous.status) && previous.status !== data.status) return reports;
  }

  const replies = previous?.replies ?? [];
  // Providers can reuse an item ID across turns (native uses the worker ID).
  // Scope only the projected key, keeping the canonical payload intact.
  const reply = reportedReply && childTurnId
    ? { ...reportedReply, childTurnId, cloudTask: data.cloudTask ?? previous?.cloudTask,
        id: JSON.stringify([childTurnId, reportedReply.id]) }
    : reportedReply;
  const appendReply = reply && !replies.some(item => item.id === reply.id);
  const history = childTurnStarted ? [] : previous?.inspections ?? [];
  const inspections = !inspection ? history : history.some(item => item.id === inspection.id)
    ? history.map(item => item.id === inspection.id && item.state === "running" ? inspection : item)
    : [...history, inspection].slice(-16);
  const status = previous && data.status === "unknown"
    ? previous.status : data.status;
  const report: WorkflowDelegation = {
    ...data,
    runAttemptId: event.runAttemptId,
    firstObservedAt: childTurnStarted ? event.createdAt : previous?.firstObservedAt ?? event.createdAt,
    lastObservedAt: event.createdAt,
    lastSequence: event.sequence,
    status,
    retiredChildTurnIds: childTurnStarted && previous?.childTurnId
      ? [...retired, previous.childTurnId] : retired,
    cloudTask: childTurnStarted ? data.cloudTask : previous?.cloudTask ?? data.cloudTask,
    reportedAgentNickname: data.reportedAgentNickname ?? previous?.reportedAgentNickname,
    reportedAgentRole: data.reportedAgentRole ?? previous?.reportedAgentRole,
    inspections: unfinished(status) ? inspections : closeInspections(inspections),
    reportedModel: data.reportedModel ?? previous?.reportedModel ?? null,
    reportedAgentPath: data.reportedAgentPath ?? previous?.reportedAgentPath,
    reportedReasoningEffort: data.reportedReasoningEffort ?? previous?.reportedReasoningEffort,
    omittedReplies: (previous?.omittedReplies ?? 0) + (appendReply && replies.length === replyLimit ? 1 : 0),
    replies: appendReply ? [...replies, reply].slice(-replyLimit) : replies,
  };
  return previous ? reports.map(item => item === previous ? report : item) : [...reports, report];
}

export function endDelegations(
  reports: readonly WorkflowDelegation[] | undefined,
  event: LifecycleEvent,
  attemptOnly = false,
): readonly WorkflowDelegation[] | undefined {
  return reports?.map(report => {
    if (report.attemptEnded || (attemptOnly && report.runAttemptId !== event.runAttemptId)) return report;
    if (!unfinished(report.status)) return { ...report, attemptEnded: true };
    return { ...report, cloudPreview: undefined, status: "interrupted", parentEnded: true, attemptEnded: true,
      inspections: closeInspections(report.inspections),
      lastObservedAt: event.createdAt, lastSequence: event.sequence };
  });
}
