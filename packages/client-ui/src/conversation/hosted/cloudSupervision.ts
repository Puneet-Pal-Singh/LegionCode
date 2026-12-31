import type { HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { CloudHost, CloudJob } from "./cloudDispatch.js";

// A scoped delivery ticket contains only IDs. A saved worker from an earlier
// visit or a different tab is never enough to initiate a new model turn.
const receipt = z.object({
  id: z.string().uuid(), request: z.string().uuid(),
}).strict();
const batches = z.array(z.array(receipt).min(1).max(4)).max(20);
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
export function reportSessions(host: CloudHost, sessions: readonly HostedSession[], sender: string) {
  const first = sessions.find(row => row.id === sender)?.dispatch;
  if (!first || !host.workspaceId || first.owner !== host.owner || first.source.kind !== host.source.kind ||
      first.source.id !== host.source.id || (first.review && !first.reportToParent)) return [];
  const rows = sessions.filter(row => {
    const d = row.dispatch;
    return !row.archivedAt && row.userId === host.owner && row.workspaceId === host.workspaceId &&
      d?.owner === host.owner && d.source.kind === first.source.kind && d.source.id === first.source.id &&
      d.turnId === first.turnId && d.attemptId === first.attemptId && d.proposalId === first.proposalId &&
      d.destination.repositoryId === first.destination.repositoryId && d.destination.branch === first.destination.branch &&
      d.destination.revision === first.destination.revision && d.destination.authority === first.destination.authority &&
      d.reportToParent === first.reportToParent && JSON.stringify(d.review) === JSON.stringify(first.review);
  }).sort((a, b) => a.dispatch!.worker - b.dispatch!.worker);
  if (rows[0]?.id !== sender || new Set(rows.map(row => row.dispatch!.worker)).size !== rows.length) return [];
  const expected = first.review?.flatMap((slot, i) => "sessionId" in slot ? [{ ...slot, worker: i + 1 }] : []);
  if (expected && (expected.length !== rows.length || expected.some((slot, i) => {
    const row = rows[i];
    return row?.id !== slot.sessionId || row.dispatch?.worker !== slot.worker || row.dispatch.requestId !== slot.requestId;
  }))) return [];
  return rows;
}
