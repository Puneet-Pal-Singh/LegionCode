import type { WorkerProtocolPort, WorkerToolResult } from "@repo/runtime-kernel";
import { toPublicProtocolError } from "@repo/platform-protocol";
import { McpCallSchema, type McpCall } from "../tools/McpCallTool.js";
import { WebSearchSchema } from "../tools/WebSearchTool.js";
import type { WebSearchPort } from "../mcp/ExaWebSearch.js";
import { assertLocalToolApproved } from "./LocalToolApproval.js";

export type McpCatalog = Array<{
  name: string;
  revision: string;
  tools: Array<{ name: string; description: string; schema: string }>;
}>;

export interface LocalMcpPort {
  catalog(signal: AbortSignal): Promise<McpCatalog>;
  call(input: McpCall, revision: string, signal: AbortSignal): Promise<string>;
}

type Approval = Parameters<typeof assertLocalToolApproved>[0];
export class LocalMcpWorker {
  private pending?: Promise<void>;
  private readonly dispatched = new Set<string>();

  constructor(
    private readonly port: LocalMcpPort | undefined,
    private readonly catalog: McpCatalog,
    private readonly approval: Pick<Approval, "admission" | "lifecycleEvents">,
    private readonly assertReady: () => Promise<void>,
    private readonly active: AbortSignal,
    private readonly webSearch?: WebSearchPort,
  ) {}

  describe() {
    return JSON.stringify(this.catalog.map(({name, tools}) => ({
      server: name, tools: tools.map(t => ({ ...t, schema: JSON.parse(t.schema) })),
    })));
  }

  async awaitQuiescence({ timeoutMs }: { timeoutMs: number }) {
    if (!this.pending) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.pending, new Promise<void>(resolve => {
        timer = setTimeout(resolve, timeoutMs);
      })]);
      return !this.pending;
    } finally {
      clearTimeout(timer);
    }
  }

  async executeTool(input: Parameters<WorkerProtocolPort["executeTool"]>[0]): Promise<WorkerToolResult> {
    const signal = input.signal ? AbortSignal.any([this.active, input.signal]) : this.active;
    const id = input.toolCall.toolCallId;
    if (this.pending || this.dispatched.has(id)) throw new Error("Duplicate or concurrent MCP call");
    let complete!: () => void;
    this.pending = new Promise<void>(resolve => { complete = resolve; });
    try {
      // The built-in search has a fixed destination and its own input schema.
      // A configured server with a similarly named tool cannot intercept it.
      if (input.toolCall.toolName === "web_search") {
        if (!this.webSearch || input.approval?.grantScope) throw new Error("Web search unavailable");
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
      }
      const call = McpCallSchema.parse(input.toolCall.input);
      const server = this.catalog.find(s => s.name === call.server);
      if (!this.port || input.toolCall.toolName !== "mcp_call" || !server?.tools.some(t => t.name === call.tool))
        throw new Error("Tool outside confirmed catalog");
      await this.assertReady();
      await assertLocalToolApproved({ ...this.approval, input, schema: McpCallSchema });
      signal.throwIfAborted();
      this.dispatched.add(id);
      const text = await this.port.call(call, server.revision, signal);
      signal.throwIfAborted();
      return { kind: "completed", output: { content: text } };
    } catch {
      if (signal.aborted) return { kind: "cancelled", reason: "MCP call interrupted" };
      if (input.toolCall.toolName === "web_search") {
        return {
          kind: "failed", disposition: "recoverable",
          failure: toPublicProtocolError({ code: "policy_denied" }),
        };
      }
      return {
        kind: "failed", disposition: "recoverable",
        failure: { code: "command_failed", message: "MCP call unavailable or failed. Check the approved tool and refresh the server in Settings before retrying.",
          retryable: false, correlationId: null, details: null },
      };
    } finally {
      this.pending = undefined;
      complete();
    }
  }
}
