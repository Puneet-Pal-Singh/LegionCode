import { workerMessageId } from "./WorkerMailbox.js";
import { DelegationIdSchema, MAX_DIRECT_WORKERS, type JsonRecord, type ObservedDelegation, type ToolCallItemContent } from "@repo/platform-protocol";
import type { CoreMessage } from "ai";
import { agentControls } from "../tools/NativeAgentTool.js";
import { identify, runChild, type Batch } from "./NativeAgentBatch.js";
import { runWithNativeCancellationPolling } from "./NativeRunCancellation.js";
import type { CloudChildControls } from "./CloudChildLoop.js";

type Worker = {
  identity: ObservedDelegation;
  budget: CloudChildControls["budget"];
  editor?: CloudChildControls["editor"];
  controller: AbortController;
  generation: number;
  acceptedGeneration?: number;
  history: CoreMessage[];
  inbox: CloudChildControls["inbox"];
  acceptsMessage?: () => boolean;
  job?: Promise<void>;
  result?: JsonRecord;
  unread: boolean;
  closed: boolean;
};

function describe(worker: Worker): JsonRecord {
  return {
    agent_id: worker.identity.delegationId, name: worker.identity.title,
    status: worker.closed ? "closed" : worker.result?.status ?? "working",
    unread: worker.unread, generation: worker.generation, remaining: worker.budget.remaining,
    can_follow_up: !worker.closed && !worker.unread && worker.result?.status === "completed" && worker.budget.available,
  };
}

/** Scoped to an admitted attempt. Only the runtime owns controllers and raw tool context. */
export class NativeAgentSession {
  private readonly workers = new Map<string, Worker>();
  private readonly launches = new Set<Batch["callId"]>();
  private failure?: { cause: unknown };
  private readonly shutdown = new AbortController();
  private readonly changed = new Set<() => void>();

  constructor(readonly reserve: CloudChildControls["reserve"], private readonly commands: CloudChildControls["workspace"]) {
    commands.mailbox.onProgress = () => this.wake();
  }

  hasName(name: string) { return Boolean(this.lookup(name)); }
  get hasRoom() { return this.workers.size < MAX_DIRECT_WORKERS; }
  get pending() {
    return [...this.workers.values()].some(worker => !worker.closed && (!worker.result || worker.unread));
  }

  acceptResult(id: string, turn: string) {
    const worker = this.workers.get(id);
    if (worker && turn === id + "_" + worker.generation) {
      worker.acceptedGeneration = worker.generation;
      worker.unread = false;
    }
  }

  check() {
    if (this.failure) throw this.failure.cause;
    this.shutdown.signal.throwIfAborted();
  }

  wake() {
    for (const notify of this.changed) notify();
  }

  private lookup(target: string) {
    return this.workers.get(target) ?? [...this.workers.values()].find(worker =>
      worker.identity.title.toLowerCase() === target.toLowerCase());
  }

  async start(batch: Omit<Batch, "cloud"> & { cloud: Omit<CloudChildControls, "inbox">; steeringPending?: () => boolean }, target?: string, role?: string): Promise<JsonRecord> {
    this.check();
    if (this.launches.has(batch.callId)) return { error: "Assignment already started. Use list_agents." };
    const task = batch.tasks[0]!;
    let worker = target ? this.lookup(target) : undefined;
    if (target && (!worker || worker.closed || worker.result?.status !== "completed" || worker.unread))
      return { error: "Follow up only after collecting a successful result from an open agent." };
    if (!worker) {
      if (!this.hasRoom || this.lookup(task.name)) return { error: "Use a unique name within the direct worker limit." };
      const identity = await identify(batch, task.name, 0);
      this.check();
      // Identity derivation yields. Recheck the attempt before publishing a
      // handle so racing starts cannot replace a running worker.
      if (!this.hasRoom || this.workers.has(identity.delegationId) || this.lookup(task.name) ||
          this.launches.has(batch.callId)) return { error: "Duplicate assignment or worker limit reached." };
      if (batch.steeringPending?.()) return { cancelled: true, reason: "steering_received" };
      worker = { identity, budget: batch.cloud.budget, editor: batch.cloud.editor, controller: new AbortController(), generation: 0,
        history: [], inbox: [], unread: false, closed: false };
      identity.reportedAgentNickname = task.name;
      identity.reportedAgentRole = role;
      this.workers.set(identity.delegationId, worker);
    }
    if (!worker.budget.available) return { error: "Worker budget exhausted." };
    this.launches.add(batch.callId);
    const current = worker;
    current.result = undefined;
    current.generation++;
    // The checkout shares this worker's controller across successful follow-ups.
    // Normal session shutdown must drain finished leases without cancelling them.
    const signal = batch.signal ?? new AbortController().signal;
    const cloud = { ...batch.cloud, budget: current.budget, editor: current.editor, generation: current.generation, history: [...current.history], inbox: current.inbox };
    const job = runChild({ ...batch, cloud }, task, 0, signal, current);
    current.acceptsMessage = () => !cloud.sealed && !current.controller.signal.aborted && !signal.aborted;
    current.job = job.then(result => {
      // A failed assignment must never seed a later request with unconfirmed instructions.
      if (result.status === "completed") current.history = cloud.history;
      current.inbox.length = 0;
      current.unread = current.acceptedGeneration !== current.generation;
      current.result = result;
    }).catch(cause => {
      if (!signal.aborted && !this.shutdown.signal.aborted) this.failure ??= { cause };
    }).finally(() => this.wake());
    return describe(current);
  }

  followup(target: string, message: string) {
    const worker = this.lookup(target);
    return worker && !worker.closed && worker.result?.status === "completed" && !worker.unread
      ? { name: worker.identity.title, task: message, evidence: "Use your previous work." } : undefined;
  }

  async control(call: ToolCallItemContent, signal: AbortSignal | undefined, cancelled: Batch["isRunCancelled"],
    steeringPending: () => boolean, collectAll = false): Promise<JsonRecord> {
    this.check();
    if (call.toolName === "list_agents") {
      const direct = [...this.workers.values()];
      const active = direct.filter(worker => !worker.closed && !worker.result).length;
      return {
        agents: direct.map(describe).concat(this.commands.listNested()),
        direct_active: active, concurrency_remaining: MAX_DIRECT_WORKERS - active,
        new_workers_remaining: MAX_DIRECT_WORKERS - direct.length,
        followups_started: this.launches.size - direct.length,
      };
    }
    if (call.toolName === "wait_agent") {
      const { targets, timeout_ms } = agentControls.wait_agent.parameters.parse(call.input);
      const selected = targets && !collectAll ? targets.map(target => this.lookup(target)) :
        [...this.workers.values()].filter(worker => !worker.closed);
      if (selected.some(worker => !worker || worker.closed)) return { error: "Unknown or closed agent." };
      // A name and an ID can select the same worker. Consume that report once.
      const valid = [...new Set(selected.filter((worker): worker is Worker => Boolean(worker)))];
      const deadline = performance.now() + (collectAll ? 120000 : timeout_ms ?? 30000);
      let timedOut = false;
      while ((collectAll || !valid.some(worker => worker.result && worker.unread)) && valid.some(worker => !worker.result)) {
        if (!collectAll && this.commands.mailbox.pending) return { results: [], agents: valid.map(describe), progress: true, timed_out: false };
        if (!collectAll && steeringPending()) return { results: [], agents: valid.map(describe), steered: true, timed_out: false };
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          timedOut = true;
          break;
        }
        // Completion of an unselected sibling also signals this session.
        await this.wait(remaining, signal, cancelled);
        this.check();
      }
      const ready = valid.filter(worker => worker.result && worker.unread);
      for (const worker of ready) if (worker.result?.status !== "completed") worker.unread = false;
      return { results: ready.map(worker => worker.result!), agents: valid.map(describe), timed_out: timedOut };
    }
    const target = call.input.target;
    const messageId = call.toolName === "send_message"
      ? await workerMessageId("root", "root", call.toolCallId) : undefined;
    this.check();
    signal?.throwIfAborted();
    const nested = this.commands.controlNested(call.toolName, typeof target === "string" ? target : undefined,
      typeof call.input.message === "string" ? call.input.message : undefined, messageId);
    if (nested) return nested;
    const worker = typeof target !== "string" ? undefined
      : messageId && DelegationIdSchema.safeParse(target).success ? this.workers.get(target) : this.lookup(target);
    if (!worker || worker.closed) return { error: "Unknown or closed agent." };
    if (call.toolName === "followup_task")
      return { error: "Follow up after collecting a successful result. Use send_message to queue active steering." };
    if (call.toolName === "send_message") {
      if (worker.result && !worker.unread && worker.result.status !== "completed")
        return { error: "This worker did not complete successfully. Start a new worker if capacity permits." };
      if (worker.result || !worker.acceptsMessage?.())
        return { error: "Read the result with wait_agent, then use followup_task." };
      const id = worker.identity.delegationId;
      const { message } = agentControls.send_message.parameters.parse(call.input);
      if (!messageId || !await this.commands.message(id, id + "_" + worker.generation, messageId, message))
        return { error: "Worker queue full or unavailable." };
      return { queued: true, ...describe(worker) };
    }
    if (call.toolName !== "close_agent" && call.toolName !== "interrupt_agent")
      return { error: "Unknown agent control." };
    if (!worker.result) worker.controller.abort();
    await worker.job;
    this.check();
    if (call.toolName === "close_agent") {
      worker.history.length = 0;
      worker.acceptsMessage = undefined;
      worker.job = undefined;
      worker.closed = true;
    }
    if (worker.result?.status !== "completed") worker.unread = false;
    return { ...worker.result, ...describe(worker) };
  }

  private async wait(ms: number, signal: AbortSignal | undefined, cancelled: Batch["isRunCancelled"]) {
    let wake!: () => void;
    const change = new Promise<void>(resolve => { wake = resolve; });
    this.changed.add(wake);
    const timer = setTimeout(wake, ms);
    signal?.addEventListener("abort", wake, { once: true });
    try {
      signal?.throwIfAborted();
      await runWithNativeCancellationPolling(change, cancelled);
      signal?.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", wake);
      this.changed.delete(wake);
    }
  }

  async stop() {
    this.commands.mailbox.onProgress = undefined;
    this.shutdown.abort();
    for (const worker of this.workers.values()) {
      if (!worker.result) worker.controller.abort();
    }
    this.wake();
    await Promise.all([...this.workers.values()].map(worker => worker.job));
    this.workers.clear();
    if (this.failure) throw this.failure.cause;
  }
}
