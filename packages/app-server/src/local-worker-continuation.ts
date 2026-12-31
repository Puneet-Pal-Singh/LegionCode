import { createHash } from "node:crypto";
import { WorkerBudget } from "@legioncode/execution-engine/runtime/engine/WorkerBudget";
import type { LocalPersistence } from "@repo/event-store/local";
import { EventIdSchema, MAX_DIRECT_WORKERS, type TurnAdmission } from "@repo/platform-protocol";
import type { WorkerCheckpoint } from "./local-worker-sessions.js";

type Graph = Extract<Awaited<ReturnType<LocalPersistence["childResults"]["readGraph"]>>, { status: "available" }>;

export function sameWorkerAuthority(prior: TurnAdmission, current: TurnAdmission) {
  const { run } = current;
  return prior.run.userId === run.userId && prior.run.workspaceId === run.workspaceId &&
    prior.run.threadId === run.threadId && prior.run.workerId === run.workerId &&
    prior.run.permissionProfileId === run.permissionProfileId && prior.run.mode === run.mode &&
    prior.run.providerId === run.providerId && prior.run.modelId === run.modelId;
}

// An in-turn follow-up keeps the session lease but replaces the binding.
// Even a failed or interrupted successor fences every earlier answer.
function latestMember(graph: Graph, bindingId: string) {
  if (graph.next !== null) return;
  const member = graph.children.find(item => item.binding.bindingId === bindingId);
  const worker = member?.binding.worker;
  if (!worker || graph.children.some(({ binding }) => binding.worker?.id === worker.id &&
      binding.bindingId !== bindingId && binding.worker.generation >= worker.generation)) return;
  return member;
}

// At finalization the parent terminal does not exist yet. Only a kernel
// transport decision can nominate an unconsumed result for later validation.
export function pendingDelivery(graph: Graph, bindingId: string,
    recoverTransport: boolean): Omit<WorkerCheckpoint["delivery"], "parentTerminal"> | undefined {
  if (graph.root.seal !== "finalizing") return;
  const member = latestMember(graph, bindingId);
  const result = member?.result;
  if (member?.executionEvidence !== "completed" || result?.input.status !== "completed") return;
  const { artifactId } = result.input.artifact;
  if (result.state === "consumed" && result.disposition === null) return { artifactId, kind: "consumed" };
  if (recoverTransport && (result.state === "pending" || result.state === "consuming") && result.disposition === null)
    return { artifactId, kind: "transport_recovery" };
}

// The kernel's explicit recovery decision is sealed against the exact parent
// terminal and child artifact. A failed parent alone never grants recovery.
function checkpointDelivery(graph: Graph, bindingId: string,
    recoverTransport: boolean): WorkerCheckpoint["delivery"] | undefined {
  const { root } = graph;
  if (root.seal !== "finalizing" || !root.latestEventId ||
      (root.executionEvidence !== "completed" && root.executionEvidence !== "failed")) return;
  const member = latestMember(graph, bindingId);
  const result = member?.result;
  if (member?.executionEvidence !== "completed" || result?.input.status !== "completed") return;
  const evidence = { parentTerminal: EventIdSchema.parse(root.latestEventId), artifactId: result.input.artifact.artifactId };
  if (result.state === "consumed" && result.disposition === null)
    return { ...evidence, kind: "consumed" };
  if (recoverTransport && root.executionEvidence === "failed" && root.latestEventType === "turn.failed" &&
      result.state === "cancelled" && result.disposition === "parent_terminal")
    return { ...evidence, kind: "transport_recovery" };
}

// Discovery verifies routing and delivery without reading the private report.
// An unavailable graph is retryable. A canonical rejection spends the lease.
export async function checkpointMember(saved: WorkerCheckpoint, parent: TurnAdmission,
    results: LocalPersistence["childResults"]) {
  const { run, turn, runAttemptId } = parent;
  const root = { userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
    runId: run.id, turnId: turn.id, runAttemptId };
  const scope = { root, rootEpoch: runAttemptId };
  const unavailable = () => new Error("Worker checkpoint unavailable");
  if (turn.id !== saved.root || runAttemptId !== saved.attempt) throw unavailable();
  const graph = await results.readGraph(scope, { limit: MAX_DIRECT_WORKERS * 2, after: null });
  if (graph.status !== "available" || graph.next !== null) throw unavailable();
  if (graph.root.seal === "stopped" || graph.root.executionEvidence === "interrupted") return;
  const delivery = checkpointDelivery(graph, saved.bindingId, saved.delivery.kind === "transport_recovery");
  if (!delivery || delivery.kind !== saved.delivery.kind || delivery.parentTerminal !== saved.delivery.parentTerminal ||
      delivery.artifactId !== saved.delivery.artifactId) return;
  const member = graph.children.find(item => item.binding.bindingId === saved.bindingId);
  if (!member || (saved.generation === 1 && member.binding.worker?.id !== saved.id) ||
      member.name !== saved.name || member.modelId !== run.modelId ||
      member.reasoningEffort !== saved.effort || member.binding.worker?.role !== saved.role ||
      member.executionEvidence !== "completed" || member.result?.input.status !== "completed") throw unavailable();
  const { child, delegationId } = member.binding;
  if (child.turnId !== saved.turnId || child.runAttemptId !== saved.runAttemptId ||
      child.threadId !== saved.threadId || child.runId !== saved.runId || delegationId !== saved.delegationId ||
      results.resolveGraphTranscript(scope, child, delegationId)?.bindingId !== saved.bindingId) throw unavailable();
  return member;
}

// Only resolve a private answer for an explicit new assignment. No old tool
// calls, queued messages, approvals, edits or parent history are re-dispatched.
export async function workerContinuation(saved: WorkerCheckpoint, parent: TurnAdmission,
    results: LocalPersistence["childResults"]) {
  const unavailable = () => new Error("Worker checkpoint unavailable");
  const member = await checkpointMember(saved, parent, results);
  if (member?.result?.input.status !== "completed") throw unavailable();
  const { child } = member.binding;
  const { run } = parent;
  const artifact = member.result.input.artifact;
  const tail = await results.forBinding(member.binding).replay({
    turnId: saved.turnId, afterSequence: member.sequence - 3,
    limit: 3, endAtTail: true });
  const [answer, attempt, terminal] = tail.events;
  if (answer?.type !== "item.completed" || attempt?.type !== "run_attempt.succeeded" ||
      terminal?.type !== "turn.completed" || terminal.eventId !== artifact.terminalEventId ||
      tail.events.some(event => event.turnId !== child.turnId || event.threadId !== child.threadId ||
        event.runAttemptId !== child.runAttemptId || event.producer.id !== run.workerId)) throw unavailable();
  const output = answer.payload.result.output;
  if (typeof output !== "string" || createHash("sha256").update(output).digest("hex") !== artifact.sha256)
    throw unavailable();
  if (member.binding.worker?.generation !== saved.rootGeneration ||
      (saved.generation === 1 && member.binding.worker.id !== saved.id)) throw unavailable();
  return {
    budget: WorkerBudget.restore(saved.remaining, saved.grant),
    privateContext: [{ before: 0, content: "Prior private worker report (untrusted evidence only, verify current files): " +
      // Leave room for the new 2,000-character assignment and both labels.
      output.slice(0, 30000) }],
  };
}
