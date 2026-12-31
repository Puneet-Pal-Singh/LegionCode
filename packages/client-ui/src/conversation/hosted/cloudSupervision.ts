import { startedChats } from "@legioncode/sdk";
import { UserInputResponseSchema, userIdFromExternalId, turnIdFromRunId, TurnIdSchema, RunAttemptIdSchema } from "@repo/platform-protocol";
import type { CloudReviewDecision, EventSequence, HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { CloudHost, CloudJob } from "./cloudDispatch.js";

// A scoped delivery ticket contains only IDs. A saved worker from an earlier
// visit or a different tab is never enough to initiate a new model turn.
const receipt = z.object({
  parent: z.object({
    turn: TurnIdSchema, attempt: RunAttemptIdSchema, proposal: z.string().min(1).max(160),
  }).strict().optional(),
  id: z.string().uuid(), request: z.string().uuid(), settled: z.literal(true).optional(),
}).strict();
const batches = z.array(z.array(receipt).min(1).max(4)).max(20);
const listeners = new Set<() => void>();
export function watchBatches(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const memory = new Map<string, z.infer<typeof batches>>();
const key = (host: CloudHost) => JSON.stringify(["worker-reports.v1", host.owner,
  host.source.kind, host.source.id, host.workspaceId]);

export function cloudBatches(host: CloudHost) {
  const id = key(host);
  const saved = memory.get(id);
  if (saved) return saved;
  try {
    const restored = batches.parse(JSON.parse(sessionStorage.getItem(id) ?? "[]"));
    // Storage preserves intent only. Reauthenticate the parent and worker
    // admissions on a new renderer before any automatic local delivery.
    if (host.source.kind === "local") {
      for (const batch of restored) for (const row of batch) delete row.settled;
    }
    return restored;
  } catch { return []; }
}

function store(host: CloudHost, value: z.infer<typeof batches>) {
  const id = key(host);
  memory.set(id, value);
  listeners.forEach(listener => listener());
  try {
    if (value.length) sessionStorage.setItem(id, JSON.stringify(value));
    else sessionStorage.removeItem(id);
  } catch { /* Web storage may be disabled. In-memory supervision lasts until reload. */ }
}

export function rememberCloudBatch(host: CloudHost, jobs: Pick<CloudJob, "sessionId" | "dispatch">[]) {
  const next = jobs.map(job => ({ id: job.sessionId, request: job.dispatch.requestId }));
  if (!next.length || cloudBatches(host).some(batch => batch[0]?.request === next[0]?.request)) return;
  store(host, batches.parse([...cloudBatches(host), next].slice(-20)));
}

// A reviewed intent survives a lost response but cannot send until the parent
// acknowledges the exact answer or its durable receipt is replayed.
export function settleReviewBatch(host: CloudHost, decision: CloudReviewDecision, confirmed: ReadonlySet<string>, settled = true) {
  const { target } = decision;
  if (!target?.report || target.owner !== host.owner || target.workspaceId !== host.workspaceId) return;
  const workers = decision.slots.flatMap(slot => "dispatch" in slot ? [slot] : []);
  if (workers.some(({ dispatch }) => dispatch.source.kind !== host.source.kind || dispatch.source.id !== host.source.id)) return;
  const requests = new Set(workers.map(slot => slot.dispatch.requestId));
  const remaining = cloudBatches(host).filter(batch => !batch.some(row => requests.has(row.request)));
  if (!settled && cloudBatches(host).some(batch => batch.some(row => requests.has(row.request) && row.settled))) return;
  const next = workers.flatMap(slot => slot.dispatch.proposalId && confirmed.has(slot.sessionId)
    ? [{ id: slot.sessionId, request: slot.dispatch.requestId, settled: settled ? true as const : undefined,
        parent: { turn: slot.dispatch.turnId, attempt: slot.dispatch.attemptId, proposal: slot.dispatch.proposalId } }] : []);
  if (next.length) remaining.push(next);
  store(host, batches.parse(remaining.slice(-20)));
}

export function retireCloudBatch(host: CloudHost, request: string) {
  store(host, cloudBatches(host).filter(batch => batch[0]?.request !== request));
}

export async function agentMessageId(sender: string, identity: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const nonce = Array.from(new Uint8Array(bytes, 0, 6), n => n.toString(16).padStart(2, "0")).join("");
  return "agent-report-" + sender + "-" + nonce;
}

// Derive sibling links from authenticated dispatches. A report body can
// confirm the order but cannot nominate a different chat or batch.
export function reportSessions(host: CloudHost, sessions: readonly HostedSession[], sender: string, included?: readonly string[]) {
  const first = sessions.find(row => row.id === sender)?.dispatch;
  if (!first || !host.workspaceId || first.owner !== host.owner || first.source.kind !== host.source.kind ||
      first.source.id !== host.source.id || (first.review && !first.reportToParent)) return [];
  const selected = first.review && included ? new Set(included) : undefined;
  const rows = sessions.filter(row => {
    const d = row.dispatch;
    if (selected && !selected.has(row.id)) return false;
    const slot = d && first.review?.[d.worker - 1];
    const pin = slot && "sessionId" in slot && slot.environmentId !== undefined ? slot : first.destination;
    return !row.archivedAt && row.userId === host.owner && row.workspaceId === host.workspaceId &&
      d?.owner === host.owner && d.source.kind === first.source.kind && d.source.id === first.source.id &&
      d.turnId === first.turnId && d.attemptId === first.attemptId && d.proposalId === first.proposalId &&
      d.destination.repositoryId === first.destination.repositoryId && d.destination.branch === first.destination.branch &&
      d.destination.revision === first.destination.revision && d.destination.authority === first.destination.authority &&
      d.destination.environmentId === pin.environmentId && d.destination.snapshotId === pin.snapshotId &&
      d.reportToParent === first.reportToParent && JSON.stringify(d.review) === JSON.stringify(first.review);
  }).sort((a, b) => a.dispatch!.worker - b.dispatch!.worker);
  if (rows[0]?.id !== sender || new Set(rows.map(row => row.dispatch!.worker)).size !== rows.length) return [];
  const expected = first.review?.flatMap((slot, i) => "sessionId" in slot && (!selected || selected.has(slot.sessionId)) ? [{ ...slot, worker: i + 1 }] : []);
  if (expected && (expected.length !== rows.length || expected.some((slot, i) => {
    const row = rows[i];
    return row?.id !== slot.sessionId || row.dispatch?.worker !== slot.worker || row.dispatch.requestId !== slot.requestId;
  }))) return [];
  return rows;
}

// Recover a lost ACK or an older full-batch intent. No model text, task text
// or worker result is needed to determine the final membership.
export async function reconcileReview(
  host: CloudHost, parent: HostedSession | undefined, worker: HostedSession,
  cancel?: AbortSignal,
  progress: { afterSequence: EventSequence | null; admitted?: ReadonlySet<string> } = { afterSequence: null },
) {
  const d = worker.dispatch;
  const local = host.source.kind === "local" ? host.reportParent : undefined;
  const threadId = local?.thread.id ?? parent?.threadId;
  const actor = local?.thread.userId ?? userIdFromExternalId(host.owner);
  if (!d?.review || !d.reportToParent || d.source.kind !== host.source.kind || d.source.id !== host.source.id ||
      (host.source.kind === "local" ? local?.thread.id !== host.source.id :
        parent?.id !== host.source.id || parent.userId !== host.owner || parent.workspaceId !== host.workspaceId) ||
      d.owner !== host.owner || worker.archivedAt || worker.userId !== host.owner ||
      worker.workspaceId !== host.workspaceId || !threadId) throw new Error("Parent scope changed.");
  const ticket = cloudBatches(host).find(batch => batch.some(row => row.id === worker.id && row.request === d.requestId));
  if (!ticket || ticket[0]?.settled) return;
  if (local && ticket.some(row => !row.parent || row.parent.turn !== d.turnId ||
      row.parent.attempt !== d.attemptId || row.parent.proposal !== d.proposalId))
    throw new Error("Local report intent changed.");
  const manifest = d.review;
  const requests = new Set(manifest.flatMap(slot => "requestId" in slot ? [slot.requestId] : []));
  const timeout = AbortSignal.timeout(20_000);
  const budget = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  // Some transports (including listSessions) cannot cancel an outstanding read.
  // Stop awaiting them too, and never let a late result advance the cursor.
  async function read<T>(start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    budget.throwIfAborted();
    const signal = AbortSignal.any([budget, AbortSignal.timeout(10_000)]);
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const result = await Promise.race([start(signal), cancelled]);
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  const limit = 128;
  for (let pageIndex = 0; pageIndex < 8; pageIndex++) {
    const { afterSequence } = progress;
    const page = await read(signal => (local?.client ?? host.client).replayLifecycleEvents(
      { turnId: d.turnId, afterSequence, limit }, { signal }));
    if (page.events.length > limit || (page.nextSequence !== null && page.nextSequence !== page.events.at(-1)?.sequence))
      throw new Error("Invalid parent replay cursor.");
    let sequence: number = afterSequence ?? 0;
    let admitted = progress.admitted;
    for (const event of page.events) {
      sequence += 1;
      if (event.threadId !== threadId || event.turnId !== d.turnId || event.runAttemptId !== d.attemptId ||
          event.sequence !== sequence) throw new Error("Parent scope changed.");
      if (event.type === "user_input.responded" && event.requestId === d.proposalId) {
        const value = event.payload.respondedBy === actor
          ? UserInputResponseSchema.parse(event.payload.response).answers.cloudDispatch?.answers[0] : undefined;
        const rows = value ? startedChats.reviewReceipt(value, manifest.length) : undefined;
        if (admitted || !rows || manifest.some((slot, i) => {
          const row = rows[i];
          return !row || row.route !== slot.route || ("sessionId" in slot &&
            (!("sessionId" in row) || row.sessionId !== slot.sessionId));
        })) throw new Error("Parent receipt mismatch.");
        admitted = new Set(rows.flatMap(row => row.status === "admitted" ? [row.sessionId] : []));
      }
      // A response may precede Stop, even across page boundaries.
      if (event.type === "turn.interrupted") admitted = undefined;
      else if (event.type !== "turn.failed" && event.type !== "turn.completed") continue;
      const next: z.infer<typeof receipt>[] = [];
      const fresh = local && admitted ? await read(() => host.client.listSessions({ includeActivity: true })) : [];
      for (const [i, slot] of manifest.entries()) {
        if (!admitted || !("sessionId" in slot)) continue;
        if (local) {
          // Local history deliberately leaves remote launches unconfirmed.
          // Require a fresh owned dispatch and its original SQL-backed scope.
          if (!ticket.some(row => row.id === slot.sessionId && row.request === slot.requestId)) continue;
          const [session] = reportSessions(host, fresh, slot.sessionId, [slot.sessionId]);
          const child = session?.dispatch;
          if (!session || !child || child.turnId !== d.turnId || child.attemptId !== d.attemptId ||
              child.proposalId !== d.proposalId || child.worker !== i + 1 || child.requestId !== slot.requestId ||
              JSON.stringify(child.review) !== JSON.stringify(manifest)) throw new Error("Worker scope changed.");
          const scope = await read(signal => host.client.getTurnScope({ sessionId: session.id, runId: child.runId, originalRequestId: child.requestId }, signal));
          if (!scope || scope.workspaceId !== host.workspaceId || scope.threadId !== session.threadId ||
              scope.turnId !== turnIdFromRunId(child.runId, child.requestId)) throw new Error("Worker admission unconfirmed.");
        } else if (!admitted.has(slot.sessionId)) continue;
        next.push({ id: slot.sessionId, request: slot.requestId, settled: true,
          parent: local ? ticket[0]?.parent : undefined });
      }
      const matches = (batch: z.infer<typeof receipt>[]) => batch.some(row => requests.has(row.request));
      budget.throwIfAborted();
      const saved = cloudBatches(host);
      if (!saved.some(batch => JSON.stringify(batch) === JSON.stringify(ticket)) ||
          saved.some(batch => matches(batch) && batch[0]?.settled)) return;
      const remaining = saved.filter(batch => !matches(batch));
      if (next.length) remaining.push(next);
      store(host, remaining);
      return;
    }
    budget.throwIfAborted();
    if (!page.events.length) throw new Error("Parent receipt unavailable.");
    progress.afterSequence = sequence;
    if (admitted) progress.admitted = admitted;
    if (page.nextSequence === null) throw new Error("Parent receipt unavailable.");
  }
  throw new Error("Parent replay requires another batch.");
}
