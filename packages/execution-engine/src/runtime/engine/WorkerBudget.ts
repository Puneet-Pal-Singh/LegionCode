import {
  LocalSubagentAssignmentSchema, MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, type LocalSubagentAssignment,
} from "@repo/platform-protocol";
import type { LLMTextRequest, LLMTextResponse } from "../llm/types.js";

export type WorkerLimits = NonNullable<LocalSubagentAssignment["budget"]>;
export interface WorkspaceReservation {
  budget: WorkerBudget;
  settle(): void;
}

const limitsSchema = LocalSubagentAssignmentSchema.shape.budget;
const reply = 256;
// After spawn, retain a coordination reply, collection and final synthesis.
const parent = { steps: 3, tools: 2, output: 3 * reply };
const synthesis = { steps: 1, tools: 0, output: reply };
const inspection = { steps: 2, tools: 1, output: 2 * reply };

/** One serial model stream. Cost remains with the run/session provider.
 * Only trusted owner policy may opt a direct assignment into a second hop. */
export class WorkerBudget {
  private steps: number;
  private tools: number;
  private output: number;
  private delegations: number;
  private followups: number;
  private readonly depth: number;
  private readonly fanout: number;
  private readonly children = new Set<WorkerBudget>();
  private admissions = { workspace: 0, evidence: 0 };
  private busy = false;
  private closed = false;

  constructor(request?: WorkerLimits, owner?: WorkerLimits) {
    const limits = limitsSchema.parse(request);
    const ceiling = limitsSchema.parse(owner);
    this.steps = Math.min(limits?.max_steps ?? 32, ceiling?.max_steps ?? 32);
    this.tools = Math.min(limits?.max_tools ?? 48, ceiling?.max_tools ?? 48);
    this.output = Math.min(limits?.max_output_tokens ?? 65536, ceiling?.max_output_tokens ?? 65536);
    this.followups = Math.min(limits?.max_followups ?? MAX_DIRECT_WORKERS, ceiling?.max_followups ?? MAX_DIRECT_WORKERS);
    // Existing single-argument callers can grant one hop only.
    this.delegations = Math.min(limits?.max_delegations ?? 0, ceiling ? ceiling.max_delegations ?? 0 : MAX_NESTED_WORKERS);
    this.depth = Math.min(limits?.max_depth ?? 1, ceiling?.max_depth ?? 1, this.delegations);
    this.fanout = Math.min(limits?.max_fanout ?? MAX_NESTED_WORKERS, ceiling?.max_fanout ?? MAX_NESTED_WORKERS, this.delegations);
    if (!this.depth || !this.fanout) this.delegations = 0;
  }

  get remaining() {
    return { steps: this.steps, tools: this.tools, output_tokens: this.output, delegations: this.delegations };
  }

  get partition() {
    return { ...this.remaining, depth: this.depth, fanout: this.fanout, active: this.children.size,
      followups: this.followups, admitted: { ...this.admissions }, closed: this.closed };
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

  takeFollowup() {
    if (!this.available || this.children.size || !this.followups) return false;
    this.followups--;
    return true;
  }

  // Spawn has spent its own step and tool. Debit the admission and any
  // explicitly requested onward share together, before publishing the lease.
  reserveWorkspace(steps: number, request?: WorkerLimits): WorkspaceReservation | undefined {
    if (!this.available || !this.hasSlot || !Number.isSafeInteger(steps)) return;
    const limits = limitsSchema.parse(request);
    const share = limits?.max_delegations ?? 0;
    if (share && (this.depth < 2 || share >= this.delegations || limits?.max_depth === 0 || limits?.max_fanout === 0)) return;
    const room = Math.min(steps, this.steps);
    if (room < parent.steps + inspection.steps || this.tools < parent.tools + inspection.tools ||
        this.output < parent.output + inspection.output) return;
    const child = new WorkerBudget({
      max_steps: Math.min(limits?.max_steps ?? Math.ceil(room / 2), room - parent.steps),
      max_output_tokens: Math.min(limits?.max_output_tokens ?? Math.floor(this.output / 2), this.output - parent.output),
      max_tools: Math.min(limits?.max_tools ?? Math.ceil(this.tools / 2), this.tools - parent.tools),
      max_delegations: share,
      max_depth: Math.min(limits?.max_depth ?? 1, this.depth - 1),
      max_fanout: Math.min(limits?.max_fanout ?? this.fanout, this.fanout),
      max_followups: 0,
    });
    if (!child.canContinue) return;
    child.admissions = this.admissions;
    this.admissions.workspace++;
    this.delegations -= 1 + share;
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
