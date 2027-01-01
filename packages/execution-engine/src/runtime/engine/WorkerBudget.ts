import { MAX_DIRECT_WORKERS } from "@repo/platform-protocol";
import {
  coordination, denied, limitsSchema, normalizeWorkerGrant, replyTokens as reply, validWindow,
  WorkerBudgetBalanceSchema, WorkerBudgetSnapshotSchema,
  type BudgetDecision, type BudgetReason, type WorkerBudgetBalance, type WorkerBudgetSnapshot, type WorkerLimits, type WorkerWindow,
} from "./WorkerGrants.js";
import type { LLMTextRequest, LLMTextResponse } from "../llm/types.js";

export type { WorkerLimits } from "./WorkerGrants.js";
export type WorkspaceMode = "interactive" | "inspection";
export interface DispatchWindow {
  window: WorkerWindow;
  mode?: WorkspaceMode;
  // Keep one tool for the owner while an unanswered child can still arrive.
  protectReply?: boolean;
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

export type WorkspaceSettlement =
  | { disposition: "already_settled" }
  | { disposition: "refunded" | "stopped"; unused: WorkerBudget["remaining"] };

export interface AccountedReservation {
  budget: WorkerBudget;
  settle(): WorkspaceSettlement;
}

export class WorkerBudgetError extends Error {
  // Terminal refusals have no later synthesis request. Expose a private
  // disposition per call without copying provider arguments into errors.
  readonly refusals: readonly { index: number; scope: "workspace" | "evidence" | "tool"; reason: BudgetReason }[];

  constructor(readonly reason: BudgetReason, calls: LLMTextResponse["toolCalls"] = []) {
    super("Worker budget denied: " + reason);
    this.refusals = calls.map(({ toolName }, index) => ({
      index, reason, scope: toolName === "spawn_agent" ? "workspace" : toolName === "spawn_agents" ? "evidence" : "tool",
    }));
  }
}

const synthesis = { steps: 1, tools: 0, output_tokens: reply };
const inspection = { steps: 2, tools: 1, output_tokens: 2 * reply };
// A private replacement needs separate read, edit and synthesis turns.
const implementation = { steps: 3, tools: 2, output_tokens: 3 * reply };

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
  private awaitingFollowup = false;
  private inspecting = false;
  private busy = false;
  private reviewWindow?: { room: WorkerWindow; reserve: number; dispatched: boolean };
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
    // Discovery can inspect a verified checkpoint. Only a successful
    // generation claim may spend it or lend it to a nested worker.
    budget.dispatched = true;
    budget.awaitingFollowup = true;
    budget.admissions = saved.admitted;
    return budget;
  }

  // Call only after physical drain and verification of terminal evidence.
  snapshot(): WorkerBudgetSnapshot | undefined {
    if (!this.available || this.reviewWindow || !this.dispatched || this.children.size || !this.followups) return;
    return WorkerBudgetSnapshotSchema.parse(this.current);
  }

  // Never persist the temporarily reduced balance of an outstanding lease.
  get balance(): WorkerBudgetBalance {
    if (this.busy || this.reviewWindow || this.leased || this.children.size) throw new WorkerBudgetError("busy");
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

  get available() { return !this.blocked; }
  get canContinue() { return this.available && this.steps > 1 && this.output >= 2 * reply && this.tools > 0; }
  private get blocked(): BudgetReason | undefined {
    if (this.closed) return "closed";
    if (this.stopped) return "stopped";
    if (this.busy || this.inspecting) return "busy";
    if (!this.steps) return "steps";
    if (!this.output) return "output_tokens";
  }
  private capacity(window: WorkerWindow): WorkerWindow {
    if (!validWindow(window)) throw new WorkerBudgetError("invalid_window");
    return { steps: Math.min(window.steps, this.steps), tools: Math.min(window.tools, this.tools),
      output_tokens: Math.min(window.output_tokens, this.output) };
  }

  // Discovery includes one launch request. At admission it is already spent.
  private plan(window: WorkerWindow, kind: WorkspaceMode | "evidence", beforeSpawn: boolean, request?: WorkerLimits, edits = false) {
    const blocked = this.blocked;
    if (blocked) return denied(blocked);
    if (this.awaitingFollowup) return denied("followup_required");
    if (this.reviewWindow) return denied("busy");
    if (!validWindow(window)) return denied("invalid_window");
    if (!this.delegations) return denied("delegations");
    if (this.children.size >= this.fanout || (kind === "inspection" && this.children.size)) return denied("fanout");
    const parsed = limitsSchema.safeParse(request);
    if (!parsed.success) return denied("invalid_grant");
    const limits = parsed.data;
    const transfer = limits?.max_delegations ?? 0;
    if (transfer && (kind !== "interactive" || this.depth < 2 || limits?.max_depth === 0)) return denied("depth");
    if (transfer >= this.delegations) return denied("delegations");
    if (transfer && limits?.max_fanout === 0) return denied("fanout");
    const room = this.capacity(window);
    const launch = beforeSpawn ? 1 : 0;
    const steps = room.steps - launch;
    const tools = room.tools - launch;
    const output = room.output_tokens - launch * reply;
    const keep = kind === "interactive" || this.children.size ? coordination : synthesis;
    const minimum = kind === "evidence" ? synthesis : edits ? implementation : inspection;
    const grant = {
      max_steps: Math.min(limits?.max_steps ?? Math.ceil(steps / 2), steps - keep.steps),
      max_tools: Math.min(limits?.max_tools ?? Math.ceil(tools / 2), tools - keep.tools),
      max_output_tokens: Math.min(limits?.max_output_tokens ?? Math.max(minimum.output_tokens, Math.floor(output / 2)),
        output - keep.output_tokens),
      max_delegations: transfer, max_followups: 0,
      max_depth: Math.min(transfer, this.depth - 1),
      max_fanout: Math.min(transfer, this.fanout),
    };
    if (grant.max_steps < minimum.steps) return denied("steps");
    if (grant.max_tools < minimum.tools) return denied("tools");
    if (grant.max_output_tokens < minimum.output_tokens) return denied("output_tokens");
    return { ok: true, grant, reserve: keep.output_tokens + (beforeSpawn ? minimum.output_tokens : 0) } as const;
  }

  delegationDecision(window: WorkerWindow, kind: WorkspaceMode | "evidence", request?: WorkerLimits): BudgetDecision<void> {
    const plan = this.plan(window, kind, true, request);
    return plan.ok ? { ok: true, value: undefined } : plan;
  }

  canOfferWorkspace(window: WorkerWindow, mode: WorkspaceMode = "interactive", request?: WorkerLimits) {
    return this.delegationDecision(window, mode, request).ok;
  }

  canOfferImplementation(window: WorkerWindow) {
    return this.plan(window, "interactive", true, undefined, true).ok;
  }

  canOfferReview(window: WorkerWindow) { return this.delegationDecision(window, "evidence").ok; }
  get canDelegate() { return this.canOfferReview(this.remaining); }
  get canDelegateWorkspace() { return this.canOfferWorkspace(this.remaining); }

  followupDecision(input: FollowupAdmission): BudgetDecision<WorkerWindow> {
    const blocked = this.blocked;
    if (input.signal.aborted) return denied("stopped");
    if (blocked) return denied(blocked);
    if (this.children.size || this.reviewWindow) return denied("busy");
    if (!this.followups) return denied("followups");
    if (input.completedGeneration === undefined || !this.dispatched) return denied("incomplete");
    if (input.collectedGeneration === undefined) return denied("uncollected");
    if (input.completedGeneration !== this.generation || input.collectedGeneration !== this.generation)
      return denied("stale_generation");
    if (!Number.isSafeInteger(input.startedThisAttempt) || input.startedThisAttempt < 0 ||
        input.startedThisAttempt >= MAX_DIRECT_WORKERS) return denied("attempt_followups");
    if (!validWindow(input.window)) return denied("invalid_window");
    if (!input.window.steps) return denied("steps");
    if (!input.window.output_tokens) return denied("output_tokens");
    return { ok: true, value: this.capacity(input.window) };
  }

  canFollowup(input: FollowupAdmission) { return this.followupDecision(input).ok; }

  // Consume synchronously alongside the host's unique call and attempt count.
  tryTakeFollowup(input: FollowupAdmission): BudgetDecision<WorkerWindow> {
    const decision = this.followupDecision(input);
    if (decision.ok) {
      this.awaitingFollowup = false;
      this.dispatched = false;
      this.generation++;
      this.followups--;
    }
    return decision;
  }

  takeFollowup(input: FollowupAdmission): WorkerWindow | undefined {
    const result = this.tryTakeFollowup(input);
    return result.ok ? result.value : undefined;
  }

  // Inspection requires a blocking join, no messaging and automatic report
  // collection. The owner cannot dispatch again until the lease settles.
  reserveWorkspace(window: number | WorkerWindow, request?: WorkerLimits,
      mode: WorkspaceMode = "interactive"): WorkspaceReservation | undefined {
    const room = typeof window === "number" ? { ...this.remaining, steps: window } : window;
    const result = this.tryReserveWorkspace(room, request, mode);
    return result.ok ? result.value : undefined;
  }

  tryReserveWorkspace(window: WorkerWindow, request?: WorkerLimits,
      mode: WorkspaceMode = "interactive", edits = false): BudgetDecision<AccountedReservation> {
    if (mode !== "interactive" && mode !== "inspection") return denied("invalid_grant");
    if (edits && mode !== "interactive") return denied("scope");
    const plan = this.plan(window, mode, false, request, edits);
    if (!plan.ok) return plan;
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
    return { ok: true, value: { budget: child, settle: () => this.release(child) } };
  }

  // Cancellation fences admission only. The host owns physical cancellation
  // and must drain transports, checkout and editor releases before settlement.
  stop() {
    this.stopped = true;
    // A stopped balance is storable for accounting, never resumable.
    this.followups = 0;
    for (const child of this.children) child.stop();
  }

  // The scheduler holds the reservation even between model calls. Editor
  // wrappers retain the same budget identity across their settlement hooks.
  beginJob(signal: AbortSignal) {
    if (signal.aborted) throw new WorkerBudgetError("stopped");
    const blocked = this.blocked;
    if (blocked) throw new WorkerBudgetError(blocked);
    if (!this.leased || this.scheduled) throw new WorkerBudgetError("busy");
    this.scheduled = true;
    const cancel = () => this.stop();
    signal.addEventListener("abort", cancel, { once: true });
    return () => {
      signal.removeEventListener("abort", cancel);
      this.scheduled = false;
    };
  }

  private release(child: WorkerBudget): WorkspaceSettlement {
    if (!this.children.has(child)) return { disposition: "already_settled" };
    if (child.scheduled || child.busy || child.reviewWindow || child.children.size) throw new WorkerBudgetError("busy");
    child.leased = false;
    const unused = child.close();
    this.children.delete(child);
    this.inspecting = false;
    this.steps += unused.steps;
    this.tools += unused.tools;
    this.output += unused.output_tokens;
    this.delegations += unused.delegations;
    // A stopped owner can only pass this credit up on its own settlement.
    // The receipt describes an internal transfer, never a second pool refund.
    return { disposition: child.stopped || this.stopped ? "stopped" : "refunded", unused };
  }

  close(): WorkerBudget["remaining"] {
    if (this.leased || this.busy || this.reviewWindow || this.children.size) throw new WorkerBudgetError("busy");
    this.closed = true;
    const unused = this.remaining;
    this.steps = this.tools = this.output = this.delegations = this.followups = 0;
    return unused;
  }

  // NativeAgentBatch issues the evidence request on this same budget. Keep
  // the window across its async identity and gateway preflight, without
  // reserving a workspace or charging the review twice.
  async review<T>(window: WorkerWindow, run: () => Promise<T>): Promise<BudgetDecision<T>> {
    if (this.reviewWindow) return denied("busy");
    const plan = this.plan(window, "evidence", false);
    if (!plan.ok) return plan;
    // Own the identity before runChild publishes its start. A failed review
    // still used its admission even if the provider never saw a request.
    this.reviewWindow = { room: this.capacity(window), reserve: plan.reserve, dispatched: false };
    this.delegations--;
    this.admissions.evidence++;
    try {
      return { ok: true, value: await run() };
    } finally {
      this.reviewWindow = undefined;
    }
  }

  async generate(request: LLMTextRequest, send: (request: LLMTextRequest) => Promise<LLMTextResponse>,
    review = false, rejected?: (response: LLMTextResponse) => Promise<void>,
    dispatch?: DispatchWindow): Promise<LLMTextResponse> {
    request.signal?.throwIfAborted();
    if (this.reviewWindow && (!review || this.reviewWindow.dispatched)) throw new WorkerBudgetError("busy");
    const room = this.capacity(this.reviewWindow?.room ?? dispatch?.window ?? this.remaining);
    const blocked = this.blocked;
    if (blocked || !room.steps) throw new WorkerBudgetError(blocked ?? "steps");
    if (this.awaitingFollowup) throw new WorkerBudgetError("followup_required");
    const tools = request.tools;
    if (tools && Object.keys(tools).length) {
      if (review || !room.tools) throw new WorkerBudgetError("tools");
      if (room.steps < 2) throw new WorkerBudgetError("steps");
      if (room.output_tokens < 2 * reply) throw new WorkerBudgetError("output_tokens");
    }
    let reserve = tools && Object.keys(tools).length ? reply : 0;
    if (this.reviewWindow) {
      reserve = this.reviewWindow.reserve;
    } else if (review || tools?.spawn_agent || tools?.spawn_agents) {
      const kind = tools?.spawn_agent ? dispatch?.mode ?? "interactive" : "evidence";
      // A last-hop reader needs the same room for read, message and final
      // as an editor needs for read, edit and final. Protect the launch only
      // when it fits. Actual admission still honors smaller requested grants.
      const lastHop = this.delegations === 1 && this.depth >= 1;
      const protectThreeSteps = !review && kind === "interactive" &&
        (lastHop || !!tools?.request_edit) && this.canOfferImplementation(room);
      const plan = this.plan(room, kind, !review, undefined, protectThreeSteps);
      if (!plan.ok) throw new WorkerBudgetError(plan.reason);
      reserve = plan.reserve;
    }
    // Prior calls may have launched a child or read a different file. Keep
    // an edit and synthesis affordable whenever another read can precede them.
    if (tools?.read_file && tools.request_edit &&
        room.steps >= implementation.steps && room.tools >= implementation.tools &&
        room.output_tokens >= implementation.output_tokens) {
      reserve = Math.max(reserve, 2 * reply);
    }
    const cap = Math.min(request.maxOutputTokens ?? 2048, room.output_tokens - reserve);
    if (!Number.isSafeInteger(cap) || cap <= 0) throw new WorkerBudgetError("output_tokens");
    if (this.reviewWindow) this.reviewWindow.dispatched = true;
    else if (review) {
      this.delegations--;
      this.admissions.evidence++;
    }
    this.dispatched = false;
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
        throw new WorkerBudgetError("stopped", response.toolCalls);
      }
      const count = response.toolCalls?.length ?? 0;
      const protectedTools = dispatch?.protectReply && room.tools ? 1 : 0;
      if (count > room.tools - protectedTools || (count && !tools)) {
        // Deny the complete batch. A review has no tools and cannot wipe
        // out its owner's unrelated allowance. Preserve future windows.
        if (tools) this.tools -= Math.min(count, room.tools - protectedTools);
        await rejected?.(response);
        throw new WorkerBudgetError("tools", response.toolCalls);
      }
      this.tools -= count;
      this.dispatched = true;
      return response;
    } finally {
      this.busy = false;
    }
  }
}
