import { MAX_DIRECT_WORKERS } from "@repo/platform-protocol";
import {
  coordination, limitsSchema, normalizeWorkerGrant, replyTokens as reply, validWindow,
  WorkerBudgetBalanceSchema, WorkerBudgetSnapshotSchema,
  type WorkerBudgetBalance, type WorkerBudgetSnapshot, type WorkerLimits, type WorkerWindow,
} from "./WorkerGrants.js";
import type { LLMTextRequest, LLMTextResponse } from "../llm/types.js";

export type { WorkerLimits } from "./WorkerGrants.js";
export type WorkspaceMode = "interactive" | "inspection";
export interface DispatchWindow {
  window: WorkerWindow;
  mode?: WorkspaceMode;
}

// Generations refer to the lifetime budget. Hosts verify the corresponding
// binding/receipt before reporting completion and collection.
export interface FollowupAdmission {
  completedGeneration: number | undefined;
  collectedGeneration: number | undefined;
  startedThisAttempt: number;
  window: WorkerWindow;
  signal: AbortSignal;
}
export interface WorkspaceReservation {
  budget: WorkerBudget;
  settle(): void;
}

const synthesis = { steps: 1, tools: 0, output_tokens: reply };
const inspection = { steps: 2, tools: 1, output_tokens: 2 * reply };

/** One serial model stream. Cost remains with the run/session provider.
 * Checkpoint restoration never creates a fresh assignment allowance. */
export class WorkerBudget {
  private steps: number;
  private tools: number;
  private output: number;
  private delegations: number;
  private followups: number;
  private generation = 1;
  private readonly depth: number;
  private readonly fanout: number;
  private readonly children = new Set<WorkerBudget>();
  private admissions = { workspace: 0, evidence: 0 };
  private dispatched = false;
  private inspecting = false;
  private busy = false;
  private stopped = false;
  private closed = false;
  private leased = false;
  private scheduled = false;

  constructor(request?: WorkerLimits, owner?: WorkerLimits) {
    const grant = normalizeWorkerGrant(request, owner);
    this.steps = grant.max_steps;
    this.tools = grant.max_tools;
    this.output = grant.max_output_tokens;
    this.followups = grant.max_followups;
    this.delegations = grant.max_delegations;
    this.depth = grant.max_depth;
    this.fanout = grant.max_fanout;
  }

  static restore(value: unknown, owner: WorkerLimits) {
    const saved = WorkerBudgetSnapshotSchema.parse(value);
    const ceiling = limitsSchema.unwrap().parse(owner);
    const spent = saved.admitted.workspace + saved.admitted.evidence;
    const budget = new WorkerBudget({
      max_steps: saved.steps, max_tools: saved.tools, max_depth: saved.depth, max_fanout: saved.fanout,
      max_delegations: Math.min(saved.delegations, Math.max(0, (ceiling.max_delegations ?? 0) - spent)),
      max_followups: Math.min(saved.followups, Math.max(0, (ceiling.max_followups ?? MAX_DIRECT_WORKERS) -
        (saved.lifetimeGeneration - 1))),
    }, ceiling);
    budget.output = Math.min(saved.output_tokens, budget.output);
    budget.generation = saved.lifetimeGeneration;
    budget.dispatched = true;
    budget.admissions = saved.admitted;
    return budget;
  }

  // Call only after physical drain and verification of terminal evidence.
  snapshot(): WorkerBudgetSnapshot | undefined {
    if (!this.available || !this.dispatched || this.children.size || !this.followups) return;
    return WorkerBudgetSnapshotSchema.parse(this.current);
  }

  // Never persist the temporarily reduced balance of an outstanding lease.
  get balance(): WorkerBudgetBalance {
    if (this.busy || this.leased || this.children.size) throw new Error("Worker budget still in use");
    return WorkerBudgetBalanceSchema.parse(this.current);
  }

  get remaining() {
    return { steps: this.steps, tools: this.tools, output_tokens: this.output, delegations: this.delegations };
  }

  private get current(): WorkerBudgetBalance {
    return { ...this.remaining, depth: Math.min(this.depth, this.delegations),
      fanout: Math.min(this.fanout, this.delegations), followups: this.followups,
      lifetimeGeneration: this.generation, admitted: { ...this.admissions } };
  }

  get partition() {
    return { ...this.current, active: this.children.size, stopped: this.stopped, closed: this.closed };
  }

  get heldSteps(): number {
    let held = this.steps;
    for (const child of this.children) held += child.heldSteps;
    return held;
  }

  get available() { return !this.stopped && !this.closed && !this.busy && !this.inspecting && this.steps > 0 && this.output > 0; }
  get canContinue() { return this.available && this.steps > 1 && this.output >= 2 * reply && this.tools > 0; }
  private get hasSlot() { return this.delegations > 0 && this.children.size < this.fanout; }
  private capacity(window: WorkerWindow): WorkerWindow {
    if (!validWindow(window)) throw new Error("Invalid worker window");
    return { steps: Math.min(window.steps, this.steps), tools: Math.min(window.tools, this.tools),
      output_tokens: Math.min(window.output_tokens, this.output) };
  }

  // Discovery includes one launch request. At admission it is already spent.
  private plan(window: WorkerWindow, kind: WorkspaceMode | "evidence", beforeSpawn: boolean, request?: WorkerLimits) {
    if (!this.available || !this.hasSlot || (kind === "inspection" && this.children.size)) return;
    const limits = limitsSchema.parse(request);
    const transfer = limits?.max_delegations ?? 0;
    if (transfer && (kind !== "interactive" || this.depth < 2 || transfer >= this.delegations ||
        limits?.max_depth === 0 || limits?.max_fanout === 0)) return;
    const room = this.capacity(window);
    const launch = beforeSpawn ? 1 : 0;
    const steps = room.steps - launch;
    const tools = room.tools - launch;
    const output = room.output_tokens - launch * reply;
    const keep = kind === "interactive" || this.children.size ? coordination : synthesis;
    const minimum = kind === "evidence" ? synthesis : inspection;
    const grant = {
      max_steps: Math.min(limits?.max_steps ?? Math.ceil(steps / 2), steps - keep.steps),
      max_tools: Math.min(limits?.max_tools ?? Math.ceil(tools / 2), tools - keep.tools),
      max_output_tokens: Math.min(limits?.max_output_tokens ?? Math.max(minimum.output_tokens, Math.floor(output / 2)),
        output - keep.output_tokens),
      max_delegations: transfer, max_followups: 0,
      max_depth: Math.min(transfer, this.depth - 1),
      max_fanout: Math.min(transfer, this.fanout),
    };
    if (grant.max_steps < minimum.steps || grant.max_tools < minimum.tools ||
        grant.max_output_tokens < minimum.output_tokens) return;
    return { grant, reserve: keep.output_tokens + (beforeSpawn ? minimum.output_tokens : 0) };
  }

  canOfferWorkspace(window: WorkerWindow, mode: WorkspaceMode = "interactive", request?: WorkerLimits) {
    return !!this.plan(window, mode, true, request);
  }

  canOfferReview(window: WorkerWindow) { return !!this.plan(window, "evidence", true); }
  get canDelegate() { return this.canOfferReview(this.remaining); }
  get canDelegateWorkspace() { return this.canOfferWorkspace(this.remaining); }

  canFollowup(input: FollowupAdmission) {
    return this.available && !this.children.size && this.followups > 0 && !input.signal.aborted &&
      input.completedGeneration === this.generation && input.collectedGeneration === this.generation &&
      Number.isSafeInteger(input.startedThisAttempt) && input.startedThisAttempt >= 0 &&
      input.startedThisAttempt < MAX_DIRECT_WORKERS && validWindow(input.window) &&
      input.window.steps > 0 && input.window.output_tokens > 0;
  }

  // Consume synchronously alongside the host's unique call and attempt count.
  // Hold this window in the host, leaving unused lifetime credit on this worker.
  takeFollowup(input: FollowupAdmission): WorkerWindow | undefined {
    if (!this.canFollowup(input)) return;
    const window = this.capacity(input.window);
    this.dispatched = false;
    this.generation++;
    this.followups--;
    return window;
  }

  // Inspection requires a blocking join, no messaging and automatic report
  // collection. The owner cannot dispatch again until the lease settles.
  reserveWorkspace(window: number | WorkerWindow, request?: WorkerLimits,
      mode: WorkspaceMode = "interactive"): WorkspaceReservation | undefined {
    const room = typeof window === "number" ? { ...this.remaining, steps: window } : window;
    const plan = this.plan(room, mode, false, request);
    if (!plan) return;
    const child = new WorkerBudget(plan.grant);
    this.inspecting = mode === "inspection";
    child.leased = true;
    child.admissions = this.admissions;
    // Debit the launch plus the child's exclusive share before publication.
    // Descendants count against the same branch even after the lease closes.
    this.admissions.workspace++;
    this.delegations -= 1 + child.delegations;
    this.steps -= child.steps;
    this.tools -= child.tools;
    this.output -= child.output;
    this.children.add(child);
    return { budget: child, settle: () => this.release(child) };
  }

  // Cancellation fences admission only. The host owns physical cancellation
  // and must drain transports, checkout and editor releases before settlement.
  stop() {
    this.stopped = true;
    for (const child of this.children) child.stop();
  }

  // The scheduler holds the reservation even between model calls. Editor
  // wrappers retain the same budget identity across their settlement hooks.
  beginJob(signal: AbortSignal) {
    if (!this.leased || this.scheduled || !this.available || signal.aborted)
      throw new Error("Nested reservation unavailable");
    this.scheduled = true;
    const cancel = () => this.stop();
    signal.addEventListener("abort", cancel, { once: true });
    return () => {
      signal.removeEventListener("abort", cancel);
      this.scheduled = false;
    };
  }

  private release(child: WorkerBudget) {
    if (!this.children.has(child)) return;
    if (child.scheduled || child.busy || child.children.size) throw new Error("Nested worker still running");
    child.leased = false;
    const unused = child.close();
    this.children.delete(child);
    this.inspecting = false;
    this.steps += unused.steps;
    this.tools += unused.tools;
    this.output += unused.output_tokens;
    this.delegations += unused.delegations;
  }

  close(): WorkerBudget["remaining"] {
    if (this.leased || this.busy || this.children.size) throw new Error("Worker budget still in use");
    this.closed = true;
    const unused = this.remaining;
    this.steps = this.tools = this.output = this.delegations = this.followups = 0;
    return unused;
  }

  async generate(request: LLMTextRequest, send: (request: LLMTextRequest) => Promise<LLMTextResponse>,
    review = false, rejected?: (response: LLMTextResponse) => Promise<void>,
    dispatch?: DispatchWindow): Promise<LLMTextResponse> {
    request.signal?.throwIfAborted();
    const room = this.capacity(dispatch?.window ?? this.remaining);
    if (!this.available || !room.steps) throw new Error("Worker model budget exhausted");
    const tools = !review && room.steps > 1 && room.tools && room.output_tokens >= 2 * reply ? request.tools : undefined;
    let reserve = tools ? reply : 0;
    if (review || tools?.spawn_agent || tools?.spawn_agents) {
      const kind = tools?.spawn_agent ? dispatch?.mode ?? "interactive" : "evidence";
      const plan = this.plan(room, kind, !review);
      if (!plan) throw new Error("Worker delegation budget exhausted");
      reserve = plan.reserve;
    }
    const cap = Math.min(request.maxOutputTokens ?? 2048, room.output_tokens - reserve);
    if (!Number.isSafeInteger(cap) || cap <= 0) throw new Error("Worker model budget exhausted");
    if (review) {
      this.delegations--;
      this.admissions.evidence++;
    }
    this.busy = true;
    this.steps--;
    this.output -= cap;
    try {
      const response = await send({ ...request, tools, maxOutputTokens: cap });
      const used = response.usage.completionTokens;
      if (Number.isSafeInteger(used) && used >= 0)
        this.output = Math.max(0, this.output + cap - used);
      if (this.stopped || request.signal?.aborted) {
        await rejected?.(response);
        throw new Error("Worker budget stopped");
      }
      const count = response.toolCalls?.length ?? 0;
      if (count > room.tools || (count && !tools)) {
        this.tools = 0;
        await rejected?.(response);
        throw new Error("Worker tool budget exhausted");
      }
      this.tools -= count;
      this.dispatched = true;
      return response;
    } finally {
      this.busy = false;
    }
  }
}
