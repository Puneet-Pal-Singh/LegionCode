import type { LocalTurnConfiguration } from "@repo/platform-protocol";
import type { WorkerProtocolPort, WorkerToolResult } from "@repo/runtime-kernel";
import { McpCallSchema, type McpCall } from "../tools/McpCallTool.js";
import { assertLocalToolApproved } from "./LocalToolApproval.js";

export type McpCatalog = Array<{
  name: string;
  revision: string;
  tools: Array<{ name: string; description: string; schema: string }>;
}>;

// Only captured native Build turns can create this identity. Never take it
// from a tool argument, draft or the currently focused Desktop workspace.
export function localMcpScope(run: Approval["admission"]["run"]) {
  if (run.mode !== "auto_edit" || run.harnessSelection?.selection != null || !run.providerId)
    throw new Error("MCP requires an admitted native Build turn");
  return { workspaceId: run.workspaceId, providerId: run.providerId, agentId: "native" as const };
}

export type LocalMcpScope = ReturnType<typeof localMcpScope>;
export interface LocalMcpPort {
  catalog(scope: LocalMcpScope, signal: AbortSignal, tools?: LocalTurnConfiguration["mcpTools"]): Promise<McpCatalog>;
  call(scope: LocalMcpScope, input: McpCall, revision: string, signal: AbortSignal): Promise<string>;
}

export function scopeMcpCatalog(catalog: McpCatalog, selection: LocalTurnConfiguration["mcpTools"]) {
  if (!selection) return catalog;
  const scoped = catalog.map(server => ({
    ...server,
    tools: server.tools.filter(tool => selection.some(ref =>
      ref.revision === server.revision && ref.server === server.name && ref.tool === tool.name)),
  })).filter(server => server.tools.length > 0);
  // A stale selection must never expand the catalog or resolve to another server.
  return scoped.reduce((count, server) => count + server.tools.length, 0) === selection.length ? scoped : [];
}

type Approval = Parameters<typeof assertLocalToolApproved>[0];
export class LocalMcpWorker {
  private pending?: Promise<void>;
  private readonly dispatched = new Set<string>();

  constructor(
    private readonly port: LocalMcpPort,
    private readonly catalog: McpCatalog,
    private readonly approval: Pick<Approval, "admission" | "lifecycleEvents">,
    private readonly assertReady: () => Promise<void>,
    private readonly active: AbortSignal,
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
      const call = McpCallSchema.parse(input.toolCall.input);
      const server = this.catalog.find(s => s.name === call.server);
      if (input.toolCall.toolName !== "mcp_call" || !server?.tools.some(t => t.name === call.tool))
        throw new Error("Tool outside confirmed catalog");
      await this.assertReady();
      await assertLocalToolApproved({ ...this.approval, input, schema: McpCallSchema });
      signal.throwIfAborted();
      this.dispatched.add(id);
      const text = await this.port.call(localMcpScope(this.approval.admission.run), call, server.revision, signal);
      signal.throwIfAborted();
      return { kind: "completed", output: { content: text } };
    } catch {
      if (signal.aborted) return { kind: "cancelled", reason: "MCP call interrupted" };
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
