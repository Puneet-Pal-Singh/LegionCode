import { workerMessageId } from "./WorkerMailbox.js";
import { DelegationIdSchema, MAX_DIRECT_WORKERS, type JsonRecord, type ObservedDelegation, type ToolCallItemContent } from "@repo/platform-protocol";
import type { CoreMessage } from "ai";
import { agentControls } from "../tools/NativeAgentTool.js";
import { workerOptions } from "./NativeWorkerPreflight.js";
import { checkAssignment, identify, runChild, type Batch } from "./NativeAgentBatch.js";
import { runWithNativeCancellationPolling } from "./NativeRunCancellation.js";
import type { CloudChildControls } from "./CloudChildLoop.js";
import { WorkerBudget } from "./WorkerBudget.js";

type Remaining = WorkerBudget["remaining"];
type SavedWorker = { identity: ObservedDelegation; generation: number; remaining: Remaining };

type ResumeOutcome =
  | { kind: "rejected" }
  | { kind: "retired"; generation: number }
  | { kind: "resumed"; saved: SavedWorker & {
    messages: { role: "user" | "assistant"; content: string }[];
  } };

export interface HostedWorkerStore {
  permissionsCurrent(): boolean;
  list(): Promise<(SavedWorker & { resumable: boolean })[]>;
  create(identity: ObservedDelegation, remaining: Remaining): Promise<boolean>;
  resume(id: string, previous: number): Promise<ResumeOutcome>;
  check(id: string, generation: number): Promise<void>;
  assertLease(id: string, generation: number, checkoutId: string): Promise<void>;
  finish(id: string, generation: number, remaining: Remaining, assignment: string, writable: boolean): Promise<boolean>;
  retire(id: string, generation: number, state: "closed" | "stopped" | "non_resumable"): Promise<void>;
}

// The host creates a fresh gateway per admitted attempt. Keep custody out of
// serializable model requests and never resolve a store from a caller-supplied ID.
const hosted = new WeakMap<Batch["gateway"], HostedWorkerStore>();
export function bindHostedWorkerStore(gateway: Batch["gateway"], store: HostedWorkerStore) {
  if (hosted.has(gateway)) throw new Error("Duplicate hosted worker owner");
  hosted.set(gateway, store);
}

// Read only the host-serialized opening assignment after the generation
// claim. Public observation labels are lossy and never authorize execution.
const openingOptions = workerOptions.pick({ reasoning_effort: true }).strip();

function checkpointEffort(content: string) {
  try {
    return openingOptions.parse(JSON.parse(content)).reasoning_effort;
  } catch {
    throw new Error("Invalid private worker assignment");
  }
}

type Worker = {
  effort?: string;
  restored?: boolean;
  permissionsCurrent?: HostedWorkerStore["permissionsCurrent"];
  checkpointUnavailable?: boolean;
  checkpointing?: boolean;
  claiming?: boolean;
  identity: ObservedDelegation;
  budget: CloudChildControls["budget"];
  editor?: CloudChildControls["editor"];
  controller: AbortController;
  generation: number;
  acceptedGeneration?: number;
  exhaustedGeneration?: number;
  confirmReport?: () => Promise<void>;
  history: CoreMessage[];
  inbox: CloudChildControls["inbox"];
  acceptsMessage?: () => boolean;
  job?: Promise<void>;
  result?: JsonRecord;
  unread: boolean;
  closed: boolean;
};

function canFollowUp(worker: Worker) {
  return !worker.closed && !worker.claiming && !worker.unread && worker.result?.status === "completed" &&
    !worker.checkpointUnavailable && worker.permissionsCurrent?.() !== false &&
    worker.exhaustedGeneration !== worker.generation && worker.budget.available;
}

function describe(worker: Worker): JsonRecord {
  return {
    agent_id: worker.identity.delegationId, name: worker.identity.title,
    status: worker.closed ? "closed" : worker.result?.status ?? "working",
    unread: worker.unread, generation: worker.generation, remaining: worker.budget.remaining,
    can_follow_up: canFollowUp(worker),
  };
}

/** Scoped to an admitted attempt. Only the runtime owns controllers and raw tool context. */
export class NativeAgentSession {
  private readonly workers = new Map<string, Worker>();
  private readonly launches = new Set<Batch["callId"]>();
  private failure?: { cause: unknown };
  private readonly shutdown = new AbortController();
  private readonly changed = new Set<() => void>();

  constructor(private reservation: CloudChildControls["reserve"] | undefined, private readonly commands: CloudChildControls["workspace"]) {
    commands.mailbox.onProgress = () => this.wake();
  }

  private store?: HostedWorkerStore;
  private restoring?: Promise<void>;
  private readonly lost = new Set<string>();
  private followups = 0;

  /** Call before advertising controls in a new parent turn. Only metadata
   * crosses this boundary until an explicit follow-up wins the generation. */
  async restore(gateway: Batch["gateway"]) {
    const store = hosted.get(gateway);
    if (this.store && store !== this.store) throw new Error("Hosted worker owner changed");
    if (!store) return;
    this.store = store;
    await (this.restoring ??= store.list().then(saved => {
      this.check();
      for (const { identity, generation, remaining, resumable } of saved) {
        if (!resumable || !remaining.steps || !remaining.output_tokens || generation >= 32) {
          this.lost.add(identity.delegationId);
          continue;
        }
        const budget = new WorkerBudget({
          max_steps: remaining.steps, max_tools: remaining.tools,
          max_output_tokens: remaining.output_tokens, max_delegations: remaining.delegations,
        });
        this.workers.set(identity.delegationId, {
          identity, budget, generation, permissionsCurrent: store.permissionsCurrent, restored: true, controller: new AbortController(),
          history: [], inbox: [], unread: false, closed: false,
          result: { status: "completed", agent_id: identity.delegationId, name: identity.title },
        });
      }
    }));
  }

  get hasHandles() { return this.workers.size > 0 || this.lost.size > 0; }
  get reserve() { return this.reservation; }

  setReserve(value: CloudChildControls["reserve"]) {
    this.check();
    if (this.reservation || this.launches.size) throw new Error("Worker reservation already bound");
    this.reservation = value;
  }

  hasName(name: string) { return Boolean(this.lookup(name)); }
  get hasRoom() { return this.store?.permissionsCurrent() !== false && this.workers.size < MAX_DIRECT_WORKERS; }
  get pending() {
    return [...this.workers.values()].some(worker => !worker.closed && (!worker.result || worker.unread));
  }

  acceptResult(id: string, turn: string, exhausted = false) {
    const worker = this.workers.get(id);
    if (!worker || worker.closed || turn !== id + "_" + worker.generation ||
        worker.acceptedGeneration === worker.generation || worker.exhaustedGeneration === worker.generation) return;
    worker.unread = false;
    if (exhausted) worker.exhaustedGeneration = worker.generation;
    else {
      worker.acceptedGeneration = worker.generation;
      // Recovery can settle before or after runChild returns. Join a late
      // checkpoint to the same barrier used by follow-up, close and shutdown.
      if (worker.confirmReport) {
        worker.job = worker.confirmReport().catch(cause => { this.failure ??= { cause }; }).finally(() => this.wake());
      }
    }
    worker.confirmReport = undefined;
    this.wake();
  }

  async assertLease(id: string, generation: number, checkoutId = id) {
    const worker = this.workers.get(id);
    if (!this.store || !worker || worker.generation !== generation || worker.closed || worker.result ||
        (checkoutId !== id && !this.commands.listNested().some(child => child.agent_id === checkoutId && child.parent === id)))
      throw new Error("Invalid hosted worker lease");
    worker.controller.signal.throwIfAborted();
    await this.store.assertLease(id, generation, checkoutId);
    worker.controller.signal.throwIfAborted();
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

  private releaseHandle(worker: Worker) {
    worker.closed = true;
    worker.confirmReport = undefined;
    worker.history.length = 0;
    worker.inbox.length = 0;
    worker.acceptsMessage = undefined;
    worker.job = undefined;
    worker.unread = false;
    // A worker launched in this attempt still consumes its quota.
    if (worker.restored) this.workers.delete(worker.identity.delegationId);
  }

  async start(batch: Omit<Batch, "cloud"> & { cloud: Omit<CloudChildControls, "inbox" | "reserve"> & { reserve?: CloudChildControls["reserve"] }; steeringPending?: () => boolean }, target?: string): Promise<JsonRecord> {
    this.check();
    await this.restore(batch.gateway);
    this.check();
    batch.signal?.throwIfAborted();
    if (this.store && !this.store.permissionsCurrent())
      return { error: "Worker permissions changed. Start a new turn to delegate." };
    const reserve = this.reservation;
    if (!reserve || (batch.cloud.reserve && batch.cloud.reserve !== reserve))
      throw new Error("Worker reservation unavailable");
    if (!batch.cloud.local && (!this.store || !batch.signal)) throw new Error("Hosted worker custody unavailable");
    if (batch.cloud.parentDelegationId || batch.cloud.workspace !== this.commands || batch.tasks.length !== 1)
      throw new Error("Invalid direct worker scope");
    if (this.launches.has(batch.callId)) return { error: "Assignment already started. Use list_agents." };
    const task = batch.tasks[0]!;
    let worker = target ? this.lookup(target) : undefined;
    if (target && (!worker || !canFollowUp(worker)))
      return { error: "Follow up only after collecting a successful result from an open agent." };
    if (worker && (task.context || task.role || task.model || task.owned_paths || task.verification ||
        task.reasoning_effort !== undefined))
      return { error: "Follow-ups inherit the worker's model, effort, context and scope." };
    if (worker && !worker.restored) batch.route = { ...batch.route, reasoningEffort: worker.effort };
    const checked = checkAssignment({ ...batch, cloud: worker
      ? { editor: worker.editor, generation: worker.generation + 1 } : batch.cloud }, task);
    if ("error" in checked) return { error: checked.error };
    if (!worker) {
      if (!this.hasRoom || this.lookup(task.name)) return { error: "Use a unique name within the direct worker limit." };
      const identity = await identify(batch, task.name, 0);
      this.check();
      // Identity derivation yields. Recheck the attempt before publishing a
      // handle so racing starts cannot replace a running worker.
      if (!this.hasRoom || this.workers.has(identity.delegationId) || this.lookup(task.name) ||
          this.launches.has(batch.callId)) return { error: "Duplicate assignment or worker limit reached." };
      if (batch.steeringPending?.()) return { cancelled: true, reason: "steering_received" };
      worker = { identity, effort: checked.reasoningEffort, permissionsCurrent: this.store?.permissionsCurrent, budget: batch.cloud.budget, editor: batch.cloud.editor, controller: new AbortController(), generation: 0,
        history: [], inbox: [], unread: false, closed: false };
      identity.reportedAgentNickname = task.name;
      identity.reportedAgentRole = checked.role;
      this.workers.set(identity.delegationId, worker);
    }
    if (!worker.budget.available) return { error: "Worker budget exhausted." };
    this.launches.add(batch.callId);
    const current = worker;
    const store = this.store;
    const id = current.identity.delegationId;
    if (store) {
      current.claiming = true;
      try {
        if (!target) {
          if (!await store.create(current.identity, current.budget.remaining)) {
            this.workers.delete(id);
            return { error: "Duplicate assignment or worker limit reached." };
          }
        } else {
          await current.job;
          this.check();
          batch.signal?.throwIfAborted();
          if (current.checkpointUnavailable || current.exhaustedGeneration === current.generation)
            return { error: "Worker report unavailable. This generation cannot resume." };
          const outcome = await store.resume(id, current.generation);
          if (outcome.kind !== "resumed") {
            // Neither a lost claim nor an already retired generation gives
            // this handle authority to issue a later close against its old ID.
            this.releaseHandle(current);
            if (outcome.kind === "retired") current.generation = outcome.generation;
            return { error: "Worker checkpoint is no longer resumable." };
          }
          const { saved } = outcome;
          if (saved.generation !== current.generation + 1 || saved.identity.delegationId !== id)
            throw new Error("Invalid worker continuation receipt");
          const remaining = current.budget.remaining;
          if (saved.identity.providerChildId !== current.identity.providerChildId ||
              saved.identity.title !== current.identity.title || saved.remaining.steps !== remaining.steps ||
              saved.remaining.tools !== remaining.tools || saved.remaining.output_tokens !== remaining.output_tokens ||
              saved.remaining.delegations !== remaining.delegations)
            throw new Error("Worker checkpoint changed during admission");
          if (current.restored) {
            const first = saved.messages[0];
            if (first?.role !== "user") throw new Error("Missing private worker assignment");
            current.effort = checkpointEffort(first.content);
            batch.route = { ...batch.route, reasoningEffort: current.effort };
            const resumed = checkAssignment({ ...batch, cloud: { generation: saved.generation } }, task);
            if ("error" in resumed) {
              current.generation = saved.generation;
              this.releaseHandle(current);
              await store.retire(id, saved.generation, "non_resumable");
              return { error: resumed.error };
            }
            current.history = saved.messages;
          }
          current.restored = false;
        }
        this.check();
        batch.signal?.throwIfAborted();
        // Permission changes can also race the return from the host. The
        // newly claimed generation is the only one we can retire here.
        if (!store.permissionsCurrent()) {
          current.generation++;
          this.releaseHandle(current);
          await store.retire(id, current.generation, "non_resumable");
          return { error: "Worker permissions changed. Start a new turn to delegate." };
        }
      } catch (cause) {
        // A failed receipt may follow a committed claim. Fence the local
        // handle and leave uncertain ownership to terminal settlement.
        this.releaseHandle(current);
        throw cause;
      } finally {
        current.claiming = false;
      }
    }
    if (target) this.followups++;
    current.result = undefined;
    current.generation++;
    // The checkout shares this worker's controller across successful follow-ups.
    // Normal session shutdown must drain finished leases without cancelling them.
    const signal = batch.signal ?? new AbortController().signal;
    const cloud = { ...batch.cloud, reserve, budget: current.budget, editor: current.editor, generation: current.generation, history: [...current.history], inbox: current.inbox };
    const generation = current.generation;
    const gatewayFor = (checkout: string): Batch["gateway"] => store ? {
      generateText: async request => {
        await store.check(id, generation);
        request.signal?.throwIfAborted();
        return batch.gateway.generateText({
          ...request,
          beforeWorkerDispatch: async () => {
            await this.assertLease(id, generation, checkout);
            request.signal?.throwIfAborted();
            await request.beforeWorkerDispatch?.();
            // Dispatch persistence can yield to a live permission change.
            // Only this fence can prove refusal before the provider call.
            request.signal?.throwIfAborted();
            if (!store.permissionsCurrent()) {
              await request.refuseWorkerDispatch?.();
              throw new Error("Hosted worker permissions changed");
            }
          },
        });
      },
    } : batch.gateway;
    // Stop may interrupt a lease check or inbox close before runChild reaches
    // its terminal callback. Track only acknowledged starts for this subtree.
    const open = new Map<string, ObservedDelegation>();
    const interruptOpen = async () => {
      for (const child of [...open.values()].reverse()) {
        open.delete(child.delegationId);
        try {
          await batch.observe(child);
        } catch (cause) {
          // Keep the shutdown barrier intact for siblings on append failure.
          this.failure ??= { cause };
        }
      }
    };
    const observe: Batch["observe"] = async event => {
      const direct = event.delegationId === id;
      const terminal = event.status === "completed" || event.status === "failed" || event.status === "interrupted";
      if (store) {
        if (direct) {
          if (event.parentDelegationId || event.childTurnId !== id + "_" + generation)
            throw new Error("Invalid worker generation");
        } else if (event.parentDelegationId !== id) throw new Error("Invalid nested worker parent");
        if (event.childTurnStarted || event.inspection?.state === "running" || event.workerAction?.state === "running")
          await store.check(id, generation);
        if (terminal) {
          // Never retry an ambiguous append. Children settle before their owner.
          open.delete(event.delegationId);
          if (direct && (signal.aborted || current.controller.signal.aborted)) await interruptOpen();
        }
      }
      await batch.observe(event);
      if (store && event.childTurnStarted) {
        const { delegationId, parentDelegationId, providerChildId, childTurnId, title, reportedModel } = event;
        open.set(delegationId, {
          delegationId, parentDelegationId, providerChildId, childTurnId, title, reportedModel,
          provider: "native", status: "interrupted",
          ...(event.cloudTask ? { cloudTask: "Private worker assignment" } : {}),
        });
      }
      // Parent Stop fences all remaining leases in the turn terminal transaction.
      // An explicit worker control owns its retirement after the job drains.
      if (store && direct && !signal.aborted && !current.closed &&
          (event.status === "failed" || event.status === "interrupted"))
        await store.retire(id, generation, event.status === "failed" ? "non_resumable" : "stopped");
    };
    const job = runChild({
      ...batch, cloud, gateway: gatewayFor(id), observe,
      nestedCheckoutGateway: (owner, checkout) => {
        if (owner !== id || checkout === id) throw new Error("Invalid nested checkout owner");
        return gatewayFor(checkout);
      },
    }, task, 0, signal, current);
    current.acceptsMessage = () => !cloud.sealed && !current.controller.signal.aborted && !signal.aborted;
    current.job = job.then(async result => {
      if (result.status === "completed" && current.exhaustedGeneration !== generation) {
        const confirm = async () => {
          // A stop can win while the private report or public completion is
          // being written. Never assert a lease already released by that stop.
          if (signal.aborted || current.closed || current.controller.signal.aborted) return;
          current.checkpointing = true;
          try {
            if (store && !await store.finish(id, generation, current.budget.remaining, JSON.stringify({ ...task, reasoning_effort: current.effort }), !!current.editor)) {
              current.checkpointUnavailable = true;
              return;
            }
            if (!current.closed) current.history = cloud.history;
          } finally {
            current.checkpointing = false;
          }
        };
        // Leave deferred delivery to the mailbox. Until it succeeds the
        // generation cannot resume and terminal settlement fences it as lost.
        if (result.reportUnconfirmed && current.acceptedGeneration !== generation) current.confirmReport = confirm;
        else await confirm();
      }
      current.inbox.length = 0;
      current.unread = current.acceptedGeneration !== generation && current.exhaustedGeneration !== generation;
      current.result = result;
    }).catch(async cause => {
      const cancelled = current.controller.signal;
      if (signal.aborted || cancelled.aborted) await interruptOpen();
      if (cancelled.aborted && cause === cancelled.reason) return;
      if (!signal.aborted && !this.shutdown.signal.aborted) this.failure ??= { cause };
    }).finally(() => this.wake());
    return describe(current);
  }

  followup(target: string, message: string) {
    const worker = this.lookup(target);
    return worker && canFollowUp(worker)
      ? { name: worker.identity.title, task: message, evidence: "Use your previous work." } : undefined;
  }

  async control(call: ToolCallItemContent, signal: AbortSignal | undefined, cancelled: Batch["isRunCancelled"],
    steeringPending: () => boolean, collectAll = false): Promise<JsonRecord> {
    this.check();
    if (call.toolName === "list_agents") {
      const direct = [...this.workers.values()];
      const active = direct.filter(worker => !worker.closed && !worker.result).length;
      return {
        agents: direct.map(describe).concat(this.commands.listNested(),
          [...this.lost].map(agent_id => ({ agent_id, status: "non_resumable", can_follow_up: false }))),
        direct_active: active, concurrency_remaining: MAX_DIRECT_WORKERS - active,
        new_workers_remaining: this.hasRoom ? MAX_DIRECT_WORKERS - direct.length : 0,
        followups_started: this.followups,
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
    if (typeof target === "string" && this.lost.has(target)) return { error: "Worker is non-resumable." };
    if (worker?.claiming) return { error: "Worker continuation in progress." };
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
    const active = !worker.result || worker.checkpointing;
    const retire = call.toolName === "close_agent" || (active && this.store);
    // Block follow-ups and late recovery before reading the job barrier.
    // During confirmation the work is complete and still owns its lease.
    if (retire) worker.closed = true;
    if (active && !worker.checkpointing) worker.controller.abort();
    await worker.job;
    this.check();
    if (retire) {
      await this.store?.retire(worker.identity.delegationId, worker.generation,
        call.toolName === "close_agent" ? "closed" : "stopped");
      this.releaseHandle(worker);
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

  async stop(drain = false) {
    this.commands.mailbox.onProgress = undefined;
    this.shutdown.abort();
    for (const worker of this.workers.values()) {
      // Only a qualified parent transport loss permits draining. Explicit
      // Stop still reaches the entire subtree through the parent signal.
      if (!drain && !worker.result && !worker.checkpointing) worker.controller.abort();
    }
    this.wake();
    await Promise.all([...this.workers.values()].map(worker => worker.job));
    try {
      if (drain) {
        // No further parent inference will collect these reports. Retry only
        // private storage and let finish verify the durable generation. Do
        // not claim a parent acknowledgement or launch a new assignment.
        await this.commands.mailbox.retryReports();
        for (const worker of this.workers.values()) {
          if (worker.confirmReport && !worker.closed && !worker.controller.signal.aborted)
            await worker.confirmReport();
        }
      }
    } finally {
      this.workers.clear();
    }
    if (this.failure) throw this.failure.cause;
  }
}
