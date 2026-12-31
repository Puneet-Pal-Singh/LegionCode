import type { CloudReviewDecision, HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { CloudHost, CloudJob } from "./cloudDispatch.js";

// A scoped delivery ticket contains only IDs. A saved worker from an earlier
// visit or a different tab is never enough to initiate a new model turn.
const receipt = z.object({
  id: z.string().uuid(), request: z.string().uuid(),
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
    return batches.parse(JSON.parse(sessionStorage.getItem(id) ?? "[]"));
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

// Commit a ticket only after the parent accepted the exact answer. Replace
// any earlier full-batch ticket, including when the first slot was declined.
export function settleReviewBatch(host: CloudHost, decision: CloudReviewDecision, confirmed: ReadonlySet<string>) {
  const { target } = decision;
  if (!target?.report || target.owner !== host.owner || target.workspaceId !== host.workspaceId) return;
  const workers = decision.slots.flatMap(slot => "dispatch" in slot ? [slot] : []);
  if (workers.some(({ dispatch }) => dispatch.source.kind !== host.source.kind || dispatch.source.id !== host.source.id)) return;
  const requests = new Set(workers.map(slot => slot.dispatch.requestId));
  const remaining = cloudBatches(host).filter(batch => !batch.some(row => requests.has(row.request)));
  const next = workers.flatMap(slot => confirmed.has(slot.sessionId)
    ? [{ id: slot.sessionId, request: slot.dispatch.requestId }] : []);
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
