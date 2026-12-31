import { MAX_DIRECT_WORKERS } from "@repo/platform-protocol";
import {
  coordination, limitsSchema, normalizeWorkerGrant, replyTokens as reply, validWindow, WorkerBudgetSnapshotSchema,
  type WorkerBudgetSnapshot, type WorkerLimits, type WorkerWindow,
} from "./WorkerGrants.js";
export type { WorkerLimits } from "./WorkerGrants.js";
import type { LLMTextRequest, LLMTextResponse } from "../llm/types.js";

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

const parent = { ...coordination, output: coordination.output_tokens };
const synthesis = { steps: 1, tools: 0, output: reply };
const inspection = { steps: 2, tools: 1, output: 2 * reply };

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
  private busy = false;
  private closed = false;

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
    budget.admissions = saved.admitted;
    return budget;
  }

  // Call only after physical drain and verification of terminal evidence.
  snapshot(): WorkerBudgetSnapshot | undefined {
    if (!this.available || this.children.size || !this.followups || this.steps > 31) return;
    return WorkerBudgetSnapshotSchema.parse({
      ...this.remaining, depth: Math.min(this.depth, this.delegations), fanout: Math.min(this.fanout, this.delegations),
      followups: this.followups, lifetimeGeneration: this.generation, admitted: this.admissions,
    });
  }

  get remaining() {
    return { steps: this.steps, tools: this.tools, output_tokens: this.output, delegations: this.delegations };
  }

  get partition() {
    return { ...this.remaining, depth: this.depth, fanout: this.fanout, active: this.children.size,
      followups: this.followups, lifetimeGeneration: this.generation, admitted: { ...this.admissions }, closed: this.closed };
  }

  get heldSteps(): number {
    let held = this.steps;
    for (const child of this.children) held += child.heldSteps;
    return held;
  }

  get available() { return !this.closed && !this.busy && this.steps > 0 && this.output > 0; }
  get canContinue() { return this.available && this.steps > 1 && this.output >= 2 * reply && this.tools > 0; }
  private get hasSlot() { return this.delegations > 0 && this.children.size < this.fanout; }
  private get reviewReserve() { return this.children.size ? parent : synthesis; }
  get canDelegate() {
    const reserve = this.reviewReserve;
    return this.canContinue && this.hasSlot && this.steps >= reserve.steps + 2 &&
      this.tools >= reserve.tools + 1 && this.output >= reserve.output + 2 * reply;
  }
  get canDelegateWorkspace() {
    return this.canDelegate && this.steps >= 1 + parent.steps + inspection.steps &&
      this.tools >= 1 + parent.tools + inspection.tools && this.output >= reply + parent.output + inspection.output;
  }

  canFollowup(input: FollowupAdmission) {
    return this.available && !this.children.size && this.followups > 0 && !input.signal.aborted &&
      input.completedGeneration === this.generation && input.collectedGeneration === this.generation &&
      Number.isSafeInteger(input.startedThisAttempt) && input.startedThisAttempt >= 0 &&
      input.startedThisAttempt < MAX_DIRECT_WORKERS && validWindow(input.window) &&
      input.window.steps > 0 && input.window.output_tokens > 0;
  }

  // Consume synchronously alongside the host's unique call and attempt count.
  takeFollowup(input: FollowupAdmission) {
    if (!this.canFollowup(input)) return false;
    this.generation++;
    this.followups--;
    return true;
  }

  // Spawn has already spent its own step and tool. Nested workers are terminal.
  reserveWorkspace(steps: number, request?: WorkerLimits): WorkspaceReservation | undefined {
    if (!this.available || !this.hasSlot || !Number.isSafeInteger(steps)) return;
    const limits = limitsSchema.parse(request);
    if (limits?.max_delegations) return;
    const room = Math.min(steps, this.steps);
    if (room < parent.steps + inspection.steps || this.tools < parent.tools + inspection.tools ||
        this.output < parent.output + inspection.output) return;
    const child = new WorkerBudget({
      max_steps: Math.min(limits?.max_steps ?? Math.ceil(room / 2), room - parent.steps),
      max_output_tokens: Math.min(limits?.max_output_tokens ?? Math.floor(this.output / 2), this.output - parent.output),
      max_tools: Math.min(limits?.max_tools ?? Math.ceil(this.tools / 2), this.tools - parent.tools),
      max_delegations: 0,
      max_followups: 0,
    });
    if (!child.canContinue) return;
    child.admissions = this.admissions;
    this.admissions.workspace++;
    this.delegations--;
    this.steps -= child.steps;
    this.tools -= child.tools;
    this.output -= child.output;
    this.children.add(child);
    return { budget: child, settle: () => this.release(child) };
  }

  private release(child: WorkerBudget) {
    if (!this.children.delete(child)) return;
    // Fold descendants bottom-up once. Late settlement cannot credit an
    // already released account, even if a transport is still unwinding.
    const unused = child.close();
    this.steps += unused.steps;
    this.tools += unused.tools;
    this.output += unused.output_tokens;
    this.delegations += unused.delegations;
  }

  close(): WorkerBudget["remaining"] {
    this.closed = true;
    for (const child of this.children) this.release(child);
    const unused = this.remaining;
    this.steps = this.tools = this.output = this.delegations = this.followups = 0;
    return unused;
  }

  async generate(request: LLMTextRequest, send: (request: LLMTextRequest) => Promise<LLMTextResponse>,
    review = false, rejected?: (response: LLMTextResponse) => Promise<void>): Promise<LLMTextResponse> {
    request.signal?.throwIfAborted();
    const keep = this.reviewReserve;
    if (!this.available || (review && (!this.hasSlot || this.steps <= keep.steps ||
        this.tools < keep.tools || this.output < keep.output + reply)))
      throw new Error("Worker model budget exhausted");
    const tools = !review && this.canContinue ? request.tools : undefined;
    const reserve = tools?.spawn_agent ? parent.output + inspection.output :
      tools?.spawn_agents ? keep.output + reply : review ? keep.output : tools ? reply : 0;
    const cap = Math.min(request.maxOutputTokens ?? 2048, this.output - reserve);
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
      if (this.closed) {
        await rejected?.(response);
        throw new Error("Worker budget closed");
      }
      const used = response.usage.completionTokens;
      if (Number.isSafeInteger(used) && used >= 0)
        this.output = Math.max(0, this.output + cap - used);
      const count = response.toolCalls?.length ?? 0;
      if (count > this.tools || (count && !tools)) {
        this.tools = 0;
        await rejected?.(response);
        throw new Error("Worker tool budget exhausted");
      }
      this.tools -= count;
      return response;
    } finally {
      this.busy = false;
    }
  }
}
