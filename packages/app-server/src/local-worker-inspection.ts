import { isDeepStrictEqual } from "node:util";
import { isLocalChildTool } from "@legioncode/execution-engine/runtime/desktop/LocalChildTools";
import type { WorkerContact } from "@legioncode/execution-engine/runtime/engine/WorkerMailbox";
import { agentControls } from "@legioncode/execution-engine/runtime/tools/NativeAgentTool";
import { sanitizeChildText } from "@legioncode/execution-engine/runtime/engine/CloudChildWindow";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  DelegationIdSchema, MAX_DIRECT_WORKERS, type JsonRecord, type LifecycleEvent, type ToolCallId,
} from "@repo/platform-protocol";
import { safeChildSource } from "./local-subagent-workspace.js";

type Results = LocalPersistence["childResults"];
type Scope = Parameters<Results["openRoot"]>[0];
type Binding = Parameters<Results["workerInbox"]>[0];

function excerpt(value: string, limit: number, truncated = false) {
  // Screen the complete message before clipping across a possible secret.
  const clean = sanitizeChildText(value);
  if (!clean.trim() || !safeChildSource(clean, "message.txt")) return;
  return { text: clean.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, ""), truncated: truncated || clean.length > limit };
}

// The child provider suppresses public prose. Keep only the root's own
// confirmed progress in memory, scoped to one admitted direct generation.
export class ParentUpdates {
  private readonly seen = new Set<string>();
  private readonly messages: { id: string; preview: JsonRecord }[] = [];

  constructor(private readonly outcomes: () => JsonRecord[], private readonly sender: string,
      private readonly turn: string) {}

  observe(contact: WorkerContact, current: () => boolean): WorkerContact {
    return { ...contact, handle: async (name, args, childTurn, call) => {
      const message = name === "send_message" && childTurn === this.turn
        ? agentControls.send_message.parameters.safeParse(args) : undefined;
      const receipt = await contact.handle(name, args, childTurn, call);
      const id = receipt.message_id;
      if (message?.success && message.data.target === "parent" && receipt.queued === true &&
          receipt.target === "parent" && typeof id === "string" && current() && !this.seen.has(id)) {
        this.seen.add(id);
        const preview = excerpt(message.data.message, 512);
        if (preview) {
          this.messages.push({ id, preview: { kind: "applied_to_parent", ...preview } });
          if (this.messages.length > 4) this.messages.shift();
        }
      }
      return receipt;
    } };
  }

  clear() {
    this.messages.length = 0;
    this.seen.clear();
  }

  snapshot() {
    // Queue admission alone cannot prove the parent received this body.
    const applied = this.outcomes().filter(item => item.state === "applied" &&
      item.sender === this.sender && item.sender_turn === this.turn &&
      item.recipient === "root" && item.recipient_turn === "root");
    const messages = this.messages.flatMap(({ id, preview }) =>
      applied.some(item => item.message_id === id) ? [{ ...preview }] : []);
    return { messages, omitted: this.seen.size > messages.length };
  }
}

function visibleActivity(events: readonly LifecycleEvent[], updates: ParentUpdates) {
  const messages: JsonRecord[] = [];
  const activity: JsonRecord[] = [];
  const commentary = new Map<string, string>();
  for (const event of events) {
    switch (event.type) {
      case "item.started":
        if (event.payload.kind === "commentary") commentary.set(event.itemId, "");
        break;
      case "assistant_message.delta":
        if (event.payload.phase === "commentary" && commentary.has(event.itemId))
          commentary.set(event.itemId, commentary.get(event.itemId)! + (event.payload.delta ?? ""));
        break;
      case "item.completed": {
        const text = commentary.get(event.itemId);
        if (!text || event.payload.result.previewReplaced) break;
        const preview = excerpt(text, 512);
        if (preview) messages.push({ kind: "visible", ...preview });
        break;
      }
      case "tool_call.started":
      case "tool_call.completed":
      case "tool_call.failed":
      case "tool_call.declined":
      case "tool_call.interrupted": {
        const tool = event.payload.toolName;
        if (tool && isLocalChildTool(tool)) activity.push({ tool, state: event.type === "tool_call.started"
          ? "running" : event.type === "tool_call.declined" ? "denied" : event.type.slice("tool_call.".length) });
        break;
      }
    }
  }
  const progress = updates.snapshot();
  messages.push(...progress.messages);
  return { messages: messages.slice(-4), activity: activity.slice(-16),
    omitted_earlier_entries: progress.omitted || (events[0]?.sequence ?? 1) > 1 ||
      messages.length > 4 || activity.length > 16 };
}

// Only the parent inference control path may receive this projection. Reading
// an existing receipt never opens a wait or claims a provider input.
export async function inspectLocalWorker(results: Results, scope: Scope, target: string,
    current: (binding: Binding) => ParentUpdates, acknowledged: ReadonlyMap<string, ToolCallId>,
    checkoutActive: (id: string, bindingId: string) => boolean): Promise<JsonRecord> {
  const id = DelegationIdSchema.parse(target);
  const graph = await results.readGraph(scope, { limit: MAX_DIRECT_WORKERS * 2, after: null });
  if (graph.status !== "available" || graph.next || graph.root.seal || graph.root.executionEvidence !== "started")
    throw new Error("Inactive worker graph");
  const matches = graph.children.filter(row => row.binding.delegationId === id ||
    row.nested.some(entry => entry.delegationId === id));
  const member = matches[0];
  if (!member || matches.length !== 1) throw new Error("Unknown worker");
  const { binding, executionEvidence, result } = member;
  const { child, delegationId, worker } = binding;
  if (!worker || graph.children.some(row => row.binding.worker?.id === worker.id &&
      row.binding.bindingId !== binding.bindingId && row.binding.worker.generation >= worker.generation))
    throw new Error("Stale worker");
  function authorize() {
    current(binding);
    const resolved = results.resolveGraphTranscript(scope, child, delegationId);
    if (!resolved || resolved.bindingId !== binding.bindingId) throw new Error("Unverified worker");
    return resolved.workerId;
  }
  const producer = authorize();
  async function read(afterSequence: number, limit: number) {
    if (authorize() !== producer) throw new Error("Worker changed");
    const { events } = await results.forBinding(binding).replay({
      turnId: child.turnId, afterSequence, limit, maxBytes: 512 * 1024,
    });
    if (authorize() !== producer || events.some((event, index) =>
      event.sequence !== afterSequence + index + 1 || event.turnId !== child.turnId ||
      event.threadId !== child.threadId || event.runAttemptId !== child.runAttemptId ||
      event.producer.kind !== "runtime_kernel" || event.producer.id !== producer))
      throw new Error("Invalid worker transcript");
    return events;
  }

  if (executionEvidence !== "started" && executionEvidence !== "completed" && executionEvidence !== "failed")
    throw new Error("Unverified worker status");
  // The graph also includes evidence-only reviews. Check the exact observation
  // at its recorded sequence, even when the checkout has left the live map.
  const root = { root_agent_id: delegationId, root_generation: worker.generation };
  const children: JsonRecord[] = [];
  const direct = id === delegationId;
  const route = direct ? worker.id : id;
  const selected = member.nested.find(entry => entry.delegationId === id);
  for (const entry of member.nested) {
    if (entry.delegationId !== id && entry.parentDelegationId !== route) continue;
    const [event] = await read(entry.sequence - 1, 1);
    if (entry.ownerTurnId !== child.turnId || event?.type !== "delegation.observed" ||
        event.payload.delegationId !== entry.delegationId || event.payload.provider !== "native" ||
        event.payload.parentDelegationId !== entry.parentDelegationId || event.payload.status !== entry.status)
      throw new Error("Unverified nested observation");
    if (!event.payload.cloudTask || event.payload.childTurnId !== entry.delegationId + "_1" ||
        !event.payload.providerChildId.startsWith("nested:" + entry.parentDelegationId + ":")) {
      if (entry === selected) throw new Error("Not a checkout");
      continue;
    }
    // childTurnStarted precedes open(). A registration alone cannot prove
    // checkout access. Completed descendants have already released the lease.
    const confirmed = entry.status === "working" ? checkoutActive(entry.delegationId, binding.bindingId)
      : entry.status === "completed" || (entry.status === "failed" && entry.inspections.length > 0);
    if (!confirmed) {
      if (entry === selected) throw new Error("Unconfirmed nested checkout");
      continue;
    }
    if (entry !== selected) children.push({ agent_id: entry.delegationId, status: entry.status });
  }
  if (!direct) {
    if (!selected || selected.status === "unknown" || selected.status === "interrupted")
      throw new Error("Inactive nested checkout");
    authorize();
    const turn = id + "_1";
    const reply = selected.status === "completed"
      ? results.readNestedReply(scope, child, delegationId, id, turn) : null;
    if (reply && reply.childTurnId !== turn) throw new Error("Mismatched nested reply");
    const report = reply && !reply.unconfirmed && reply.truncated !== null ? excerpt(reply.text, 4096, reply.truncated) : undefined;
    // The graph's immediate owner is a stable route. Return the current
    // delegation ID so a follow-up cannot point back to an earlier attempt.
    const parent = selected.parentDelegationId === worker.id ? delegationId : selected.parentDelegationId;
    return {
      ...root, agent_id: id, child_turn_id: turn, status: selected.status, start_confirmed: true,
      parent_agent_id: parent, report_via: parent, children, messages: [],
      activity: selected.inspections.map(({ tool, state }) => ({ tool, state })),
      delivery: { ...selected.delivery }, omitted_earlier_entries: selected.inspections.length === 16,
      report_delivery: reply && !reply.unconfirmed ? "accepted" : "unconfirmed",
      ...(report ? { report } : {}),
    };
  }

  const limit = Math.min(member.sequence, 32);
  const events = await read(member.sequence - limit, limit);
  if (events.at(-1)?.eventId !== member.latestEventId) throw new Error("Incomplete worker activity");
  let report;
  if (executionEvidence === "completed" && result?.input.status === "completed" && result.disposition === null &&
      result.input.artifact.terminalEventId === member.latestEventId) {
    authorize();
    if (result.state === "consumed") {
      const wait = acknowledged.get(binding.bindingId);
      const receipt = wait && await results.readHistoricalChildWait(scope, wait);
      authorize();
      if (!receipt || !isDeepStrictEqual(receipt.result.input, result.input))
        throw new Error("Unverified worker delivery");
      report = excerpt(receipt.result.output, 4096);
    }
  }
  authorize();
  return {
    ...root, agent_id: id, child_turn_id: child.turnId,
    status: executionEvidence === "started" ? "working" : executionEvidence, start_confirmed: true,
    ...visibleActivity(events, current(binding)), children, ...(report ? { report } : {}),
    report_delivery: result?.state === "consumed" ? "accepted" : "unconfirmed",
  };
}
