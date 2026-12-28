import { z } from "zod";
import { CloudDispatchSchema } from "@repo/platform-protocol";
import type { CloudHost, CloudJob, Proposal } from "./cloudDispatch.js";

// A scoped delivery ticket contains only IDs. A saved worker from an earlier
// visit or a different tab is never enough to initiate a new model turn.
const receipt = z.object({
  proposal: CloudDispatchSchema.pick({ turnId: true, attemptId: true, proposalId: true }).optional(),
  id: z.string().uuid(), request: z.string().uuid(),
}).strict();
const batches = z.array(z.array(receipt).min(1).max(2)).max(20);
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

export function rememberCloudBatch(host: CloudHost, jobs: CloudJob[]) {
  const next = jobs.map(({ sessionId, dispatch: { requestId, turnId, attemptId, proposalId } }) => ({
    id: sessionId, request: requestId, ...(proposalId && { proposal: { turnId, attemptId, proposalId } }),
  }));
  store(host, batches.parse([...cloudBatches(host), next].slice(-20)));
}

export function cancelProposalReport(host: CloudHost, proposal: Required<Proposal>) {
  const current = cloudBatches(host);
  const remaining = current.filter(batch => !batch.some(({ id, request, proposal: saved }) => {
    const origin = saved ?? host.sessions.find(s => s.id === id && s.dispatch?.requestId === request)?.dispatch;
    return origin?.turnId === proposal.turnId && origin.attemptId === proposal.attemptId &&
      origin.proposalId === proposal.proposalId;
  }));
  if (remaining.length !== current.length) store(host, remaining);
}

export function retireCloudBatch(host: CloudHost, request: string) {
  store(host, cloudBatches(host).filter(batch => batch[0]?.request !== request));
}

export async function agentMessageId(sender: string, identity: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const nonce = Array.from(new Uint8Array(bytes, 0, 6), n => n.toString(16).padStart(2, "0")).join("");
  return "agent-report-" + sender + "-" + nonce;
}
