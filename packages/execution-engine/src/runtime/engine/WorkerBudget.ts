import type { LocalSubagentAssignment } from "@repo/platform-protocol";
import type { LLMTextRequest, LLMTextResponse } from "../llm/types.js";

/** One serial model stream per worker. Reserve before dispatch so a failed or
 * interrupted transport cannot restore an uncertain allowance on follow-up. */
export class WorkerBudget {
  private steps: number;
  private tools: number;
  private output: number;
  private delegations: number;

  constructor(limits?: LocalSubagentAssignment["budget"]) {
    this.steps = limits?.max_steps ?? 32;
    this.tools = limits?.max_tools ?? 48;
    this.output = limits?.max_output_tokens ?? 65536;
    this.delegations = limits?.max_delegations ?? 0;
  }

  get remaining() {
    return { steps: this.steps, tools: this.tools, output_tokens: this.output, delegations: this.delegations };
  }

  get available() { return this.steps > 0 && this.output > 0; }
  get canContinue() { return this.steps > 1 && this.output >= 512 && this.tools > 0; }
  get canDelegate() { return this.delegations > 0 && this.steps >= 3 && this.tools > 0 && this.output >= 768; }

  // One spawn, one inspection and separate child and parent replies.
  get canDelegateWorkspace() {
    return this.canDelegate && this.steps >= 4 && this.tools >= 2 && this.output >= 1024;
  }

  private reservedChild = false;
  get isolated() { return this.reservedChild; }

  // The spawn call has already spent its step and tool. Partition the free
  // balance synchronously, protecting synthesis and, when possible, a reply.
  reserveWorkspace(steps: number, limits?: LocalSubagentAssignment["budget"]) {
    const room = Math.min(steps, this.steps);
    if (!this.delegations || room < 3 || this.output < 768 || !this.tools) return;
    const child = new WorkerBudget({
      max_steps: Math.min(limits?.max_steps ?? Math.ceil(room / 2), room - (room >= 4 ? 2 : 1)),
      max_output_tokens: Math.min(limits?.max_output_tokens ?? Math.max(512, Math.floor(this.output / 2)),
        this.output - (this.output >= 1024 ? 512 : 256)),
      max_tools: Math.min(limits?.max_tools ?? Math.ceil(this.tools / 2), Math.max(1, this.tools - 1)),
    });
    if (!child.canContinue) return;
    child.reservedChild = true;
    this.takeDelegation();
    this.steps -= child.steps;
    this.tools -= child.tools;
    this.output -= child.output;
    let settled = false;
    return {
      budget: child,
      settle: () => {
        if (settled) return;
        settled = true;
        this.steps += child.steps;
        this.tools += child.tools;
        this.output += child.output;
        child.steps = child.tools = child.output = 0;
      },
    };
  }

  takeDelegation() {
    // The delegating request has already been charged. Keep a synthesis turn.
    if (this.delegations < 1 || this.steps < 2 || this.output < 512)
      throw new Error("Worker delegation budget exhausted");
    this.delegations--;
  }

  async generate(request: LLMTextRequest, send: (request: LLMTextRequest) => Promise<LLMTextResponse>,
    nested: boolean | "worker" = false, rejected?: (response: LLMTextResponse) => Promise<void>): Promise<LLMTextResponse> {
    if (!this.available || (nested && (this.steps < 2 || this.output < 512)))
      throw new Error("Worker model budget exhausted");
    if (nested === true) this.takeDelegation();
    const tools = nested !== true && this.steps > (nested ? 2 : 1) && this.tools &&
      this.output >= (nested ? 768 : 512) ? request.tools : undefined;
    // A delegation offer must leave enough for the child and the caller even
    // when the model spends its full allowance on the launch request.
    const reserve = nested ? 256 : tools?.spawn_agent ? 768 : tools?.spawn_agents ? 512 : tools ? 256 : 0;
    const cap = Math.min(request.maxOutputTokens ?? 2048, this.output - reserve);
    if (cap <= 0) throw new Error("Worker model budget exhausted");
    this.steps--;
    this.output -= cap;
    const response = await send({ ...request, tools, maxOutputTokens: cap });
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
  }
}
