import { DelegationObservedEventSchema, type LifecycleEvent, type ObservedDelegation } from "@repo/platform-protocol";

type InboxCounts = Readonly<Record<NonNullable<ObservedDelegation["inboxReceipt"]>["state"], number>>;

interface WorkerActivity {
  readonly kind: "started" | "followup" | "message" | "completed" | "failed" | "interrupted";
  readonly at: string;
  readonly sequence?: number;
  readonly count?: number;
}

export interface WorkflowDelegation extends Readonly<Omit<ObservedDelegation, "reportedReply" | "inspection" | "messagesApplied" | "messageTarget" | "inboxReceipt" | "workerAction">> {
  /** Directory identity only. Never a command target. */
  readonly reviewWorkerId?: string;
  readonly inboxReceipts?: readonly NonNullable<ObservedDelegation["inboxReceipt"]>[];
  readonly delivery?: InboxCounts;
  readonly sentMessages?: readonly {
    readonly id: string;
    readonly createdAt: string;
    readonly childTurnId: string;
    readonly target: string;
    readonly name: string;
  }[];
  readonly runAttemptId: LifecycleEvent["runAttemptId"];
  readonly firstSequence?: number;
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly lastSequence: number;
  readonly replies: readonly (NonNullable<ObservedDelegation["reportedReply"]> & {
    readonly createdAt?: string;
    readonly startedAt?: string;
    readonly settledAt?: string;
    readonly inspections?: WorkflowDelegation["inspections"];
    readonly childTurnId?: string;
    readonly cloudTask?: string;
  })[];
  readonly inspections?: readonly NonNullable<ObservedDelegation["inspection" | "workerAction"]>[];
  readonly completedTasks?: readonly {
    readonly childTurnId: string;
    readonly delivery?: InboxCounts;
    readonly inspections: WorkflowDelegation["inspections"];
  }[];
  readonly unsuccessfulTasks?: readonly {
    readonly childTurnId: string;
    readonly delivery?: InboxCounts;
    readonly task: string;
    readonly undeliveredMessages?: number;
    readonly status: "failed" | "interrupted";
    readonly inspections: WorkflowDelegation["inspections"];
  }[];
  readonly retiredChildTurnIds?: readonly string[];
  readonly attemptEnded?: boolean;
  readonly parentEnded?: boolean;
  readonly recentReplyIds?: readonly string[];
  readonly omittedReplies?: number;
  readonly activity?: readonly WorkerActivity[];
  readonly activityTruncated?: boolean;
}

const replyLimit = 16;
const activityLimit = 64;

function appendActivity(previous: WorkflowDelegation | undefined, event: LifecycleEvent,
  kind: WorkerActivity["kind"], count?: number) {
  const activity = previous?.activity ?? [];
  return {
    activity: [...activity, { kind, at: event.createdAt, sequence: event.sequence, count }].slice(-activityLimit),
    activityTruncated: previous?.activityTruncated || activity.length >= activityLimit,
  };
}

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
  const { reportedReply, inspection: read, workerAction, messagesApplied, messageTarget, inboxReceipt, ...data } = event.payload;
  const inspection = workerAction ?? read;
  const child = data.reviewChild;
  let reviewWorkerId: string | undefined;
  let previous: WorkflowDelegation | undefined;
  if (child) {
    if (!DelegationObservedEventSchema.safeParse(event).success) return reports;
    reviewWorkerId = JSON.stringify(["review", event.threadId, event.turnId, event.runAttemptId,
      child.taskId, child.threadId, child.turnId, child.runId, child.runAttemptId,
      data.provider, data.delegationId, data.providerChildId, data.childTurnId]);
  }

  // A provider session may host several independent admissions. Require
  // their full receipts on every update, including terminal settlement.
  for (const report of reports) {
    const prior = report.reviewChild;
    const sameAttempt = report.runAttemptId === event.runAttemptId;
    const sameSession = sameAttempt && report.delegationId === data.delegationId;
    if ((child || prior) && sameAttempt && sameSession !==
        (report.provider === data.provider && report.providerChildId === data.providerChildId)) return reports;
    if (child && prior) {
      if (report.reviewWorkerId !== reviewWorkerId) {
        // A turn, run, attempt or provider generation cannot change owners.
        if (prior.turnId === child.turnId || prior.runId === child.runId ||
            prior.runAttemptId === child.runAttemptId ||
            (sameSession && report.childTurnId === data.childTurnId)) return reports;

        const sameTask = child.taskId !== undefined && prior.taskId === child.taskId;
        const sameThread = prior.threadId === child.threadId;
        if (sameTask && (!sameAttempt || !sameThread || report.provider !== data.provider)) return reports;
        // Only explicit, distinct tasks can run concurrently on a shared
        // thread. Without a task ID, keep each receipt independent.
        if (sameAttempt && sameThread && (sameTask || !prior.taskId || !child.taskId) &&
            (unfinished(report.status) || report.attemptEnded || report.parentEnded ||
              report.lastSequence >= event.sequence)) return reports;
        continue;
      }
      // Reviewer settlements carry no late reply. Freeze the historical
      // generation even when a duplicate arrives after a retry starts.
      if (!unfinished(report.status)) return reports;
    } else {
      if (!sameSession) continue;
      if (child || prior) return reports;
    }
    if (previous) return reports;
    previous = report;
  }
  if (child && !previous && !data.childTurnStarted) return reports;
  if (previous && previous.lastSequence >= event.sequence) return reports;

  if (previous?.attemptEnded || previous?.parentEnded) return reports;
  if (previous && (previous.provider !== data.provider || previous.parentDelegationId !== data.parentDelegationId ||
      previous.providerChildId !== data.providerChildId)) return reports;

  // Retain retired identities in the projection so a delayed start cannot
  // resurrect an earlier turn after replay or a reconnect.
  const { childTurnId } = data;
  // A reply can identify a turn before its start. Confirming that same
  // unknown turn is progress, not a follow-up that retires its own ID.
  const confirmingStart = data.childTurnStarted && data.status === "working" && previous?.status === "unknown" &&
    childTurnId !== undefined && previous.childTurnId === childTurnId;
  const childTurnStarted = data.childTurnStarted && !confirmingStart;
  const retired = previous?.retiredChildTurnIds ?? [];
  if (childTurnStarted) {
    if (!childTurnId || data.status !== "working" ||
        childTurnId === previous?.childTurnId || retired.includes(childTurnId)) return reports;
  } else if (previous) {
    // The first scoped observation can arrive before a start notification.
    // It may identify an unfinished worker, never replace a known turn.
    if (previous.childTurnId !== childTurnId &&
        (previous.childTurnId !== undefined || !unfinished(previous.status))) return reports;
    if (!unfinished(previous.status) && previous.status !== data.status) return reports;
  }

  let inboxReceipts = childTurnStarted ? [] : previous?.inboxReceipts;
  if (inboxReceipt) {
    const prior = inboxReceipts?.find(item => item.messageId === inboxReceipt.messageId);
    if (prior && (prior.state !== "queued" || inboxReceipt.state === "queued")) return reports;
    inboxReceipts = [...(inboxReceipts ?? []).filter(item => item.messageId !== inboxReceipt.messageId), inboxReceipt].slice(-96);
  }
  if (!unfinished(data.status)) inboxReceipts = reconcileInbox(inboxReceipts);

  const replies = previous?.replies ?? [];
  // Providers can reuse an item ID across turns (native uses the worker ID).
  // Scope only the projected key, keeping the canonical payload intact.
  const observedAt = previous && !childTurnStarted && !unfinished(previous.status)
    ? previous.lastObservedAt : event.createdAt;
  const reply = reportedReply && childTurnId
    ? { ...reportedReply, createdAt: event.createdAt, childTurnId, cloudTask: data.cloudTask ?? previous?.cloudTask,
        settledAt: !unfinished(data.status) ? observedAt : undefined,
        startedAt: previous?.childTurnId === childTurnId ? previous.firstObservedAt : undefined,
        inspections: data.provider === "native" ? closeInspections(previous?.inspections) : undefined,
        id: JSON.stringify([childTurnId, reportedReply.id]) }
    : reportedReply && { ...reportedReply, createdAt: event.createdAt };
  const recent = previous?.recentReplyIds ?? replies.map(item => item.id);
  const appendReply = reply && !recent.includes(reply.id);
  const history = childTurnStarted ? [] : previous?.inspections ?? [];
  const inspections = !inspection ? history : history.some(item => item.id === inspection.id)
    ? history.map(item => item.id === inspection.id && item.state === "running" ? inspection : item)
    : [...history, inspection].slice(-16);
  const status = previous && data.status === "unknown"
    ? previous.status : data.status;
  // Record accepted transitions only. Previews, inspection updates and
  // duplicate provider snapshots must never create another start or finish.
  let historyUpdate = { activity: previous?.activity, activityTruncated: previous?.activityTruncated };
  if (messagesApplied || inboxReceipt?.state === "applied") {
    historyUpdate = appendActivity(previous, event, "message", messagesApplied ?? 1);
  } else if (childTurnStarted && (previous?.childTurnId || (previous && !unfinished(previous.status)))) {
    historyUpdate = appendActivity(previous, event, "followup");
  } else if (status !== "unknown" && status !== previous?.status) {
    historyUpdate = appendActivity(previous, event, status === "working" ? "started" : status);
  }
  // Private replies are read separately. Keep their public inspection
  // history even when settlement carries no display text.
  let completedTasks = previous?.completedTasks;
  if (childTurnStarted && previous?.childTurnId && previous.provider === "native" &&
      previous.status === "completed" && !replies.some(item => item.childTurnId === previous.childTurnId)) {
    completedTasks = [...(completedTasks ?? []), {
      childTurnId: previous.childTurnId, inspections: closeInspections(previous.inspections), delivery: previous.delivery,
    }].slice(-replyLimit);
  }
  let unsuccessfulTasks = previous?.unsuccessfulTasks;
  if (childTurnStarted && previous?.childTurnId && previous.cloudTask &&
      (previous.status === "failed" || previous.status === "interrupted")) {
    unsuccessfulTasks = [...(unsuccessfulTasks ?? []), {
      childTurnId: previous.childTurnId, task: previous.cloudTask, status: previous.status,
      delivery: previous.delivery,
      inspections: closeInspections(previous.inspections),
      undeliveredMessages: previous.undeliveredMessages,
    } as const].slice(-replyLimit);
  }
  const sentMessages = messageTarget && childTurnId ? [...(previous?.sentMessages ?? []), {
    id: String(event.sequence), createdAt: event.createdAt, childTurnId, target: messageTarget,
    name: messageTarget === "parent" ? "parent" : reports.find(recipient =>
      recipient.runAttemptId === event.runAttemptId && recipient.delegationId === messageTarget
    )?.title ?? "another worker",
  }].slice(-activityLimit) : previous?.sentMessages;
  const report: WorkflowDelegation = {
    inboxReceipts,
    delivery: countInbox(inboxReceipts),
    sentMessages,
    completedTasks,
    unsuccessfulTasks,
    ...historyUpdate,
    ...data,
    reviewWorkerId,
    // A progress receipt is incremental. Only settlement, a reply or a new
    // assignment replaces the current preview.
    cloudPreview: unfinished(status) && !reportedReply
      ? data.cloudPreview ?? (childTurnStarted ? undefined : previous?.cloudPreview) : undefined,
    undeliveredMessages: data.undeliveredMessages ?? (childTurnStarted ? undefined : previous?.undeliveredMessages),
    runAttemptId: event.runAttemptId,
    firstSequence: previous?.firstSequence ?? event.sequence,
    firstObservedAt: childTurnStarted && (previous?.childTurnId || previous?.status !== "working")
      ? event.createdAt : previous?.firstObservedAt ?? event.createdAt,
    // A repeated terminal snapshot can carry a late reply, but cannot extend
    // the time spent working on an already settled assignment.
    lastObservedAt: observedAt,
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
    recentReplyIds: appendReply ? [...recent, reply.id].slice(-256) : recent,
    omittedReplies: (previous?.omittedReplies ?? 0) + (appendReply && replies.length === replyLimit ? 1 : 0),
    replies: appendReply ? [...replies, reply].slice(-replyLimit) : replies,
  };
  return previous ? reports.map(item => item === previous ? report : item) : [...reports, report];
}

function countInbox(receipts: WorkflowDelegation["inboxReceipts"]): InboxCounts | undefined {
  if (!receipts?.length) return;
  const counts = { queued: 0, applied: 0, uncertain: 0, cancelled: 0 };
  for (const receipt of receipts) counts[receipt.state]++;
  return counts;
}

function reconcileInbox(receipts: WorkflowDelegation["inboxReceipts"]) {
  return receipts?.map(item => item.state === "queued" ? { ...item, state: "uncertain" as const } : item);
}

export function endDelegations(
  reports: readonly WorkflowDelegation[] | undefined,
  event: LifecycleEvent,
  attemptOnly = false,
): readonly WorkflowDelegation[] | undefined {
  return reports?.map(report => {
    if (report.attemptEnded || (attemptOnly && report.runAttemptId !== event.runAttemptId)) return report;
    if (!unfinished(report.status)) return { ...report, attemptEnded: true };
    const inboxReceipts = reconcileInbox(report.inboxReceipts);
    return { ...report, ...appendActivity(report, event, "interrupted"), cloudPreview: undefined, status: "interrupted", parentEnded: true, attemptEnded: true,
      inboxReceipts, delivery: countInbox(inboxReceipts),
      inspections: closeInspections(report.inspections),
      lastObservedAt: event.createdAt, lastSequence: event.sequence };
  });
}
