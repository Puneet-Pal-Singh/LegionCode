import type { ConversationScope } from "./conversation-scope.js";

export type SubmissionOutcome =
  | { status: "accepted"; scope: ConversationScope }
  | { status: "unconfirmed"; scope?: ConversationScope; message: string }
  | {
      status: "cancelled";
      admission: "not-dispatched" | "unconfirmed" | "accepted";
      stopUnconfirmed?: boolean;
      scope?: ConversationScope;
    }
  | { status: "inactive"; scope?: ConversationScope };

export interface SubmissionAttempt {
  readonly token: string;
  readonly sessionId: string;
  readonly originalRunId: string;
  readonly runScopeGeneration: number;
  readonly clientMessageId: string;
  readonly intentKey: string;
  readonly proactiveDelegation?: boolean;
  readonly shareParentHistory?: boolean;
  intentFingerprint: string;
  scope: ConversationScope | null;
  wireBody: string | null;
  readonly hadPriorDispatch: boolean;
  dispatched: boolean;
  transportAbortController: AbortController | null;
  stopRequested: boolean;
  responseStatus: number | null;
  responseTupleMatches: boolean;
  transportError: string | null;
  active: boolean;
}

interface SubmissionRecord {
  readonly originalRunId: string;
  readonly key: string;
  readonly intentKey: string;
  readonly proactiveDelegation?: boolean;
  readonly shareParentHistory?: boolean;
  intentFingerprint: string;
  readonly clientMessageId: string;
  scope: ConversationScope | null;
  wireBody: string | null;
  attempt: SubmissionAttempt | null;
  outcome: SubmissionOutcome | null;
  retireWhenInactive: boolean;
  abandoned?: true;
}

const records = new Map<string, SubmissionRecord>();
// A remounted composer has new refs. Admission ownership must survive a
// round trip through another chat until the original request settles.
const submitting = new Map<string, {
  token: string;
  observers?: Set<() => void>;
}>();
const retryByIntent = new Map<string, string>();
const clientMessageOwners = new Map<string, string>();
const MAX_SETTLED_RECORDS = 512;

/** Observe only the send already in flight at mount. Re-read through the
 * current authenticated client, never pass the old request or its response. */
export function watchPendingSubmission(sessionId: string, onSettled: () => void): (() => void) | undefined {
  const pending = submitting.get(sessionId);
  if (!pending) return;
  const observers = pending.observers ??= new Set<() => void>();
  observers.add(onSettled);
  return () => { observers.delete(onSettled); };
}

export function acquireSubmissionAttempt(input: {
  sessionId: string;
  runId: string;
  runScopeGeneration: number;
  clientMessageId?: string;
  intentKey: string;
  proactiveDelegation?: boolean;
  shareParentHistory?: boolean;
  intentFingerprint: string;
}):
  | { attempt: SubmissionAttempt; reused: boolean; previousOutcome?: never }
  | { attempt: null; reused: true; previousOutcome: SubmissionOutcome }
  | null {
  if (submitting.has(input.sessionId)) return null;
  if (!input.intentKey.startsWith("explicit:")) {
    retireAbandonedRetryPayloads(
      input.sessionId,
      input.intentKey,
      input.intentFingerprint,
    );
  }
  if (
    input.clientMessageId &&
    clientMessageOwners.has(input.clientMessageId) &&
    clientMessageOwners.get(input.clientMessageId) !== input.sessionId
  ) {
    return null;
  }
  const retryKey = retryKeyFor(input.sessionId, input.intentKey, input.intentFingerprint);
  const rememberedKey = retryByIntent.get(retryKey);
  let record = rememberedKey ? records.get(rememberedKey) : undefined;
  if (
    record &&
    record.intentFingerprint === input.intentFingerprint &&
    record.outcome?.status === "accepted"
  ) {
    return { attempt: null, reused: true, previousOutcome: record.outcome };
  }
  if (
    !record ||
    record.intentFingerprint !== input.intentFingerprint
  ) {
    const clientMessageId = input.clientMessageId ?? createClientMessageId();
    const key = `${input.sessionId}\u0000${clientMessageId}`;
    const existing = records.get(key);
    if (existing?.abandoned) return null;
    if (
      existing &&
      input.intentKey.startsWith("explicit:") &&
      isTerminalOutcome(existing.outcome)
    ) {
      return { attempt: null, reused: true, previousOutcome: existing.outcome! };
    }
    if (existing && existing.intentFingerprint !== input.intentFingerprint) {
      // A changed model or branch cannot convert an ambiguous retry into
      // another send behind the caller's back.
      return null;
    }
    if (
      existing?.outcome?.status === "accepted"
    ) {
      return { attempt: null, reused: true, previousOutcome: existing.outcome };
    }
    record = existing ?? {
      originalRunId: input.runId,
      key: `${input.sessionId}\u0000${clientMessageId}`,
      intentKey: input.intentKey,
      // Device preferences belong to the first attempt, including retries before dispatch.
      proactiveDelegation: input.proactiveDelegation === true,
      shareParentHistory: input.shareParentHistory === true,
      intentFingerprint: input.intentFingerprint,
      clientMessageId,
      scope: null,
      wireBody: null,
      attempt: null,
      outcome: null,
      retireWhenInactive: false,
    };
    records.set(record.key, record);
    clientMessageOwners.set(record.clientMessageId, input.sessionId);
    retryByIntent.set(retryKey, record.key);
  }

  if (record.attempt?.active) return null;
  const attempt: SubmissionAttempt = {
    token: crypto.randomUUID(),
    sessionId: input.sessionId,
    originalRunId: record.originalRunId,
    runScopeGeneration: input.runScopeGeneration,
    clientMessageId: record.clientMessageId,
    intentKey: record.intentKey,
    proactiveDelegation: record.proactiveDelegation,
    shareParentHistory: record.shareParentHistory,
    intentFingerprint: record.intentFingerprint,
    scope: record.scope,
    wireBody: record.wireBody,
    hadPriorDispatch: record.wireBody !== null,
    dispatched: false,
    transportAbortController: null,
    stopRequested: false,
    responseStatus: null,
    responseTupleMatches: false,
    transportError: null,
    active: true,
  };
  record.attempt = attempt;
  record.outcome = null;
  submitting.set(input.sessionId, { token: attempt.token });
  return { attempt, reused: Boolean(record.scope) };
}

export function retainSubmissionReservation(
  attempt: SubmissionAttempt,
  scope: ConversationScope,
): void {
  const record = findRecord(attempt);
  if (!record) return;
  record.scope ??= scope;
  record.attempt!.scope = record.scope;
}

export function freezeSubmissionWireBody(
  attempt: SubmissionAttempt,
  wireBody: string,
): string {
  const record = findRecord(attempt);
  if (!record) return wireBody;
  record.wireBody ??= wireBody;
  attempt.wireBody = record.wireBody;
  return record.wireBody;
}

export function observeSubmissionAcknowledgement(
  attempt: SubmissionAttempt,
  response: {
    httpStatus: number;
    runId: string | null;
    threadId: string | null;
    turnId: string | null;
    runAttemptId: string | null;
  },
): void {
  attempt.responseStatus = response.httpStatus;
  const scope = attempt.scope;
  attempt.responseTupleMatches = Boolean(
    scope &&
    response.runId?.trim() === scope.runId &&
    response.threadId?.trim() === scope.threadId &&
    response.turnId?.trim() === scope.turnId &&
    response.runAttemptId?.trim() === scope.runAttemptId,
  );
}

export function finishSubmissionAttempt(
  attempt: SubmissionAttempt,
  outcome: SubmissionOutcome,
): void {
  const record = findRecord(attempt);
  attempt.active = false;
  const pending = submitting.get(attempt.sessionId);
  if (pending?.token === attempt.token) {
    submitting.delete(attempt.sessionId);
    if (pending.observers) {
      for (const notify of pending.observers) queueMicrotask(notify);
      pending.observers.clear();
    }
  }
  if (!record) return;
  record.outcome = outcome;
  if (record.retireWhenInactive || (outcome.status === "inactive" && !record.scope && !record.wireBody)) {
    attempt.wireBody = null;
    deleteSubmissionRecord(record.key, record);
    return;
  }
  const resolvedCancellation =
    outcome.status === "cancelled" && outcome.admission !== "unconfirmed";
  if (
    outcome.status === "accepted" ||
    resolvedCancellation
  ) {
    // The retry key contains the original fingerprint, including prompt
    // text. Remove it before scrubbing the settled record.
    retryByIntent.delete(retryKeyFor(attempt.sessionId, attempt.intentKey, attempt.intentFingerprint));
    record.wireBody = null;
    attempt.wireBody = null;
    record.attempt = null;
    // The fingerprint includes message content and can include image bytes.
    // A terminal result needs only the small explicit-ID tombstone below.
    record.intentFingerprint = "";
  }
  // A new composer or revision intent after a settled outcome gets a fresh ID.
  // Explicit queue IDs remain tombstoned so a keyed remount cannot submit them
  // twice. A known pre-dispatch cancellation can be explicitly submitted again.
  pruneSettledRecords();
}

export function findSubmissionAttempt(
  sessionId: string,
  clientMessageId: string,
): SubmissionAttempt | null {
  return records.get(`${sessionId}\u0000${clientMessageId}`)?.attempt ?? null;
}

/** Forget the private payload, but do not make an abandoned explicit ID
 * sendable again. A late cleanup must never touch a replacement attempt. */
export function abandonExplicitSubmission(
  identity: Pick<SubmissionAttempt, "sessionId" | "clientMessageId" | "token">,
): void {
  const { sessionId, clientMessageId, token } = identity;
  const record = records.get(`${sessionId}\u0000${clientMessageId}`);
  const attempt = record?.attempt;
  if (!record || !attempt || attempt.token !== token || record.intentKey !== `explicit:${clientMessageId}`) return;

  const retryKey = retryKeyFor(sessionId, record.intentKey, record.intentFingerprint);
  if (retryByIntent.get(retryKey) === record.key) retryByIntent.delete(retryKey);
  record.abandoned = true;
  record.intentFingerprint = attempt.intentFingerprint = "";
  record.wireBody = attempt.wireBody = null;
  attempt.transportError = null;
  record.outcome = null;
  record.scope = null;
  record.attempt = null;
  // finishSubmissionAttempt still releases the matching session lock. Its
  // token can no longer repopulate this record with a late transport result.
  attempt.transportAbortController?.abort();
  pruneSettledRecords(true);
}

export function retireSubmissionIntent(
  sessionId: string,
  clientMessageId: string,
): void {
  const sessionPrefix = `${sessionId}\u0000`;
  const explicitIntentKey = `explicit:${clientMessageId}`;
  for (const [recordKey, record] of records) {
    if (
      !recordKey.startsWith(sessionPrefix) ||
      (record.clientMessageId !== clientMessageId &&
        record.intentKey !== explicitIntentKey)
    ) {
      continue;
    }
    if (record.attempt?.active) {
      record.retireWhenInactive = true;
    } else {
      deleteSubmissionRecord(recordKey, record);
    }
  }
}

export function retireSessionSubmissionAttempts(sessionId: string): void {
  const sessionPrefix = `${sessionId}\u0000`;
  for (const [recordKey, record] of records) {
    if (!recordKey.startsWith(sessionPrefix)) continue;
    if (record.attempt?.active) {
      record.retireWhenInactive = true;
    } else {
      deleteSubmissionRecord(recordKey, record);
    }
  }
}

function findRecord(attempt: SubmissionAttempt): SubmissionRecord | undefined {
  const record = records.get(`${attempt.sessionId}\u0000${attempt.clientMessageId}`);
  return record?.attempt?.token === attempt.token ? record : undefined;
}

function createClientMessageId(): string {
  return `client_msg_${crypto.randomUUID()}`;
}

function retryKeyFor(sessionId: string, intentKey: string, fingerprint: string): string {
  return `${sessionId}\u0000${intentKey}\u0000${fingerprint}`;
}

function pruneSettledRecords(abandoned = false): void {
  // Bound abandoned IDs separately so they cannot displace ordinary receipts.
  const eligible = (record: SubmissionRecord) => !record.attempt?.active &&
    (abandoned ? record.abandoned : isTerminalOutcome(record.outcome));
  let settledCount = 0;
  for (const record of records.values()) {
    if (eligible(record)) {
      settledCount += 1;
    }
  }
  for (const [recordKey, record] of records) {
    if (settledCount <= MAX_SETTLED_RECORDS) return;
    if (!eligible(record)) continue;
    deleteSubmissionRecord(recordKey, record);
    settledCount -= 1;
  }
}

function retireAbandonedRetryPayloads(
  sessionId: string,
  intentKey: string,
  currentFingerprint: string,
): void {
  for (const [recordKey, record] of records) {
    if (
      !recordKey.startsWith(`${sessionId}\u0000`) ||
      record.intentKey !== intentKey ||
      record.intentFingerprint === currentFingerprint ||
      record.intentKey.startsWith("explicit:") ||
      record.attempt?.active
    ) {
      continue;
    }
    deleteSubmissionRecord(recordKey, record);
  }
}

function deleteSubmissionRecord(
  recordKey: string,
  record: SubmissionRecord,
): void {
  records.delete(recordKey);
  clientMessageOwners.delete(record.clientMessageId);
  for (const [retryKey, rememberedRecordKey] of retryByIntent) {
    if (rememberedRecordKey === recordKey) retryByIntent.delete(retryKey);
  }
}

function isTerminalOutcome(
  outcome: SubmissionOutcome | null,
): outcome is Extract<SubmissionOutcome, { status: "accepted" | "cancelled" }> {
  return (
    outcome?.status === "accepted" ||
    (outcome?.status === "cancelled" && outcome.admission !== "unconfirmed")
  );
}
