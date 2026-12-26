import type {
  WorkerProtocolPort,
  WorkerToolResult,
} from "@repo/runtime-kernel";
import { toPublicProtocolError } from "@repo/platform-protocol";
import { WebSearchSchema } from "../tools/WebSearchTool.js";
import type { WebSearchPort } from "../mcp/ExaWebSearch.js";
import { isPullRequestTool, parsePullRequestCommand, pullRequestSchemas, type PullRequestPort } from "../tools/PullRequestTools.js";
import { assertLocalToolApproved, assertLocalToolAuthorized } from "./LocalToolApproval.js";

type Approval = Parameters<typeof assertLocalToolAuthorized>[0];
export class LocalIntegrationWorker {
  private pending?: Promise<void>;
  private readonly dispatched = new Set<string>();

  constructor(
    private readonly approval: Pick<Approval, "admission" | "lifecycleEvents" | "toolAuthorization">,
    private readonly assertReady: () => Promise<void>,
    private readonly active: AbortSignal,
    private readonly webSearch?: WebSearchPort,
    private readonly pullRequests?: PullRequestPort,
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
      throw new Error("Duplicate or concurrent integration call");
    let complete!: () => void;
    this.pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    try {
      const { toolName } = input.toolCall;
      if (isPullRequestTool(toolName)) {
        if (!this.pullRequests || !input.approval || input.approval.grantScope)
          throw new Error("A single-use approval is required");
        const command = parsePullRequestCommand(toolName, input.toolCall.input);
        await assertLocalToolApproved({ ...this.approval, input, schema: pullRequestSchemas[toolName] });
        await this.assertReady();
        signal.throwIfAborted();
        this.dispatched.add(id);
        try {
          const content = await this.pullRequests(command, signal);
          signal.throwIfAborted();
          return { kind: "completed", output: { content } };
        } catch {
          signal.throwIfAborted();
          return {
            kind: "failed",
            disposition: "recoverable",
            failure: toPublicProtocolError({ code: "command_failed", details: { reason: "github_pr_unconfirmed" } }),
          };
        }
      }
      if (!this.webSearch || toolName !== "web_search") throw new Error("Web search unavailable");
      const query = WebSearchSchema.parse(input.toolCall.input);
      await this.assertReady();
      await assertLocalToolAuthorized({
        ...this.approval,
        input: { ...input, toolCall: { ...input.toolCall, input: query } },
        schema: WebSearchSchema,
      });
      signal.throwIfAborted();
      this.dispatched.add(id);
      return await this.webSearch(query, signal);
    } catch {
      if (signal.aborted)
        return { kind: "cancelled", reason: "Integration interrupted" };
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
