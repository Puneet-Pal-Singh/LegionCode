import {
  DelegationIdSchema, MAX_DIRECT_WORKERS, ToolCallIdSchema, type DelegationId, type ToolCallId,
} from "@repo/platform-protocol";
import { WorkerBudget, type WorkerLimits } from "./WorkerBudget.js";

type Quota = Pick<WorkerBudget["remaining"], "steps" | "tools" | "output_tokens">;
type Entry = {
  budget: WorkerBudget;
  generation: number;
  call: ToolCallId;
  state: "running" | "completed" | "closed";
  collected: boolean;
};

/** One attempt, after authoritative cost admission. Supply only the worker
 * pool left after reserving the owner's reply, collection and synthesis.
 * Each direct worker holds its partition across successful continuations. */
export class WorkerLaunchLedger {
  private readonly workers = new Map<DelegationId, Entry>();
  private readonly calls = new Set<ToolCallId>();
  private readonly free: Quota;
  private stopped = false;

  constructor(pool: Quota, private readonly signal: AbortSignal) {
    const { steps, tools, output_tokens } = pool;
    if (![steps, tools, output_tokens].every(value => Number.isSafeInteger(value) && value >= 0))
      throw new Error("Invalid worker pool");
    this.free = { steps, tools, output_tokens };
    if (signal.aborted) this.stop();
    else signal.addEventListener("abort", this.stop, { once: true });
  }

  get counts() {
    let active = 0;
    let workspace = 0;
    let evidence = 0;
    for (const entry of this.workers.values()) {
      if (entry.state === "running") active++;
      const { admitted } = entry.budget.partition;
      workspace += admitted.workspace;
      evidence += admitted.evidence;
    }
    return { direct: this.workers.size, active, followups: this.calls.size - this.workers.size,
      workspace, evidence, free: { ...this.free }, stopped: this.stopped };
  }

  direct(id: DelegationId, call: ToolCallId, owner: WorkerLimits, request?: WorkerLimits) {
    if (this.stopped || this.signal.aborted || this.workers.size >= MAX_DIRECT_WORKERS || this.workers.has(id) ||
        this.calls.has(call) || !owner || !DelegationIdSchema.safeParse(id).success ||
        !ToolCallIdSchema.safeParse(call).success) return;
    const budget = new WorkerBudget(request, owner);
    const quota = budget.remaining;
    if (quota.steps > this.free.steps || quota.tools > this.free.tools ||
        quota.output_tokens > this.free.output_tokens) return;
    this.free.steps -= quota.steps;
    this.free.tools -= quota.tools;
    this.free.output_tokens -= quota.output_tokens;
    this.workers.set(id, { budget, generation: 1, call, state: "running", collected: false });
    this.calls.add(call);
    return { budget, generation: 1 };
  }

  followup(id: DelegationId, call: ToolCallId) {
    const entry = this.workers.get(id);
    if (this.stopped || this.signal.aborted || !entry || entry.state !== "completed" || !entry.collected ||
        this.calls.has(call) || !ToolCallIdSchema.safeParse(call).success ||
        this.calls.size - this.workers.size >= MAX_DIRECT_WORKERS || !entry.budget.takeFollowup()) return;
    this.calls.add(call);
    entry.call = call;
    entry.generation++;
    entry.collected = false;
    entry.state = "running";
    return { budget: entry.budget, generation: entry.generation };
  }

  // Collection can race the terminal callback. Both must refer to the same launch.
  collect(id: DelegationId, call: ToolCallId) {
    const entry = this.workers.get(id);
    if (entry && entry.call === call && entry.state !== "closed") entry.collected = true;
  }

  settle(id: DelegationId, call: ToolCallId, status: "completed" | "failed" | "interrupted") {
    const entry = this.workers.get(id);
    if (!entry || entry.call !== call || entry.state !== "running") return;
    if (status === "completed" && entry.budget.available && entry.budget.partition.followups &&
        !entry.budget.partition.active) entry.state = "completed";
    else this.close(id, call);
  }

  // Call after draining. Never refund a launch identity or a spent admission.
  close(id: DelegationId, call: ToolCallId) {
    const entry = this.workers.get(id);
    if (!entry || entry.call !== call || entry.state === "closed") return;
    entry.state = "closed";
    const quota = entry.budget.close();
    this.free.steps += quota.steps;
    this.free.tools += quota.tools;
    this.free.output_tokens += quota.output_tokens;
  }

  readonly stop = () => {
    this.stopped = true;
    this.signal.removeEventListener("abort", this.stop);
    for (const [id, entry] of this.workers) this.close(id, entry.call);
  };
}
