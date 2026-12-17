import type {
  WorkerProtocolPort,
  WorkerToolResult,
} from "@repo/runtime-kernel";
import { toPublicProtocolError } from "@repo/platform-protocol";
import { WebSearchSchema } from "../tools/WebSearchTool.js";
import type { WebSearchPort } from "../mcp/ExaWebSearch.js";
import { assertLocalToolApproved } from "./LocalToolApproval.js";

type Approval = Parameters<typeof assertLocalToolApproved>[0];
export class LocalWebSearchWorker {
  private pending?: Promise<void>;
  private readonly dispatched = new Set<string>();

  constructor(
    private readonly approval: Pick<Approval, "admission" | "lifecycleEvents">,
    private readonly assertReady: () => Promise<void>,
    private readonly active: AbortSignal,
    private readonly webSearch: WebSearchPort,
  ) {}

  async awaitQuiescence({ timeoutMs }: { timeoutMs: number }) {
    if (!this.pending) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
      return !this.pending;
    } finally {
      clearTimeout(timer);
    }
  }

  async executeTool(
    input: Parameters<WorkerProtocolPort["executeTool"]>[0],
  ): Promise<WorkerToolResult> {
    const signal = input.signal
      ? AbortSignal.any([this.active, input.signal])
      : this.active;
    const id = input.toolCall.toolCallId;
    if (this.pending || this.dispatched.has(id))
      throw new Error("Duplicate or concurrent web search");
    let complete!: () => void;
    this.pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    try {
      if (
        input.toolCall.toolName !== "web_search" ||
        input.approval?.grantScope
      )
        throw new Error("Web search unavailable");
      const query = WebSearchSchema.parse(input.toolCall.input);
      await this.assertReady();
      await assertLocalToolApproved({
        ...this.approval,
        input: { ...input, toolCall: { ...input.toolCall, input: query } },
        schema: WebSearchSchema,
      });
      signal.throwIfAborted();
      this.dispatched.add(id);
      return await this.webSearch(query, signal);
    } catch {
      if (signal.aborted)
        return { kind: "cancelled", reason: "Web search interrupted" };
      return {
        kind: "failed",
        disposition: "recoverable",
        failure: toPublicProtocolError({ code: "policy_denied" }),
      };
    } finally {
      this.pending = undefined;
      complete();
    }
  }
}
