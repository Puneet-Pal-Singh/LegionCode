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
  get canDelegate() { return this.delegations > 0 && this.steps >= 3 && this.tools > 0 && this.output >= 768; }

  async generate(request: LLMTextRequest, send: (request: LLMTextRequest) => Promise<LLMTextResponse>,
    nested = false, rejected?: (response: LLMTextResponse) => Promise<void>): Promise<LLMTextResponse> {
    if (!this.available || (nested && (!this.delegations || this.steps < 2 || this.output < 512)))
      throw new Error("Worker model budget exhausted");
    if (nested) this.delegations--;
    const cap = Math.min(request.maxOutputTokens ?? 2048, this.output - (nested ? 256 : 0));
    const tools = !nested && this.steps > 1 && this.tools ? request.tools : undefined;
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
