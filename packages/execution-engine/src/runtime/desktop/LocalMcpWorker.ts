import { toPublicProtocolError, type LocalTurnConfiguration, type ProtocolError } from "@repo/platform-protocol";
import type { WorkerProtocolPort, WorkerToolResult } from "@repo/runtime-kernel";
import { DiscoveryError, discoveryResult, discoverySchema, searchTools } from "../tools/ToolDiscovery.js";
import { McpCallSchema, type McpCall } from "../tools/McpCallTool.js";
import { assertLocalToolApproved } from "./LocalToolApproval.js";

export type McpCatalog = Array<{
  name: string;
  revision: string;
  tools: Array<{ name: string; description: string; schema?: string }>;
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
  catalog(scope: LocalMcpScope, signal: AbortSignal, tools?: LocalTurnConfiguration["mcpTools"], includeSchema?: boolean): Promise<McpCatalog>;
  call(scope: LocalMcpScope, input: McpCall, revision: string, signal: AbortSignal): Promise<string>;
}

export function scopeMcpCatalog(catalog: McpCatalog, selection: LocalTurnConfiguration["mcpTools"]) {
  const names = new Set<string>();
  for (const server of catalog) {
    if (names.has(server.name) || new Set(server.tools.map(t => t.name)).size !== server.tools.length)
      throw new DiscoveryError("Ambiguous MCP catalog.");
    names.add(server.name);
  }
  if (!selection) return catalog;
  const scoped = catalog.map(server => ({
    ...server,
    tools: server.tools.filter(tool => selection.some(ref =>
      ref.revision === server.revision && ref.server === server.name && ref.tool === tool.name)),
  })).filter(server => server.tools.length > 0);
  // A stale selection must never expand the catalog or resolve to another server.
  return scoped.reduce((count, server) => count + server.tools.length, 0) === selection.length ? scoped : [];
}

export function mcpCatalogFailure(reason: "mcp_catalog_unavailable" | "mcp_selection_stale") {
  const unavailable = reason === "mcp_catalog_unavailable";
  return toPublicProtocolError({
    code: unavailable ? "worker_unavailable" : "policy_denied",
    retryable: unavailable,
    details: { reason },
  });
}

type CatalogResult =
  | { kind: "empty" }
  | { kind: "failed"; failure: ProtocolError }
  | { kind: "ready"; catalog: McpCatalog };

export async function loadLocalMcpCatalog(
  port: LocalMcpPort | undefined, run: Approval["admission"]["run"],
  signal: AbortSignal, selection: LocalTurnConfiguration["mcpTools"],
): Promise<CatalogResult> {
  signal.throwIfAborted();
  if (selection?.length === 0 || (!port && !selection)) return { kind: "empty" };
  if (!port) return { kind: "failed", failure: mcpCatalogFailure("mcp_catalog_unavailable") };
  const scope = localMcpScope(run);
  try {
    const entries = await port.catalog(scope, signal, selection);
    signal.throwIfAborted();
    const catalog = scopeMcpCatalog(entries, selection).filter(server => server.tools.length);
    if (catalog.length) return { kind: "ready", catalog };
    return selection
      ? { kind: "failed", failure: mcpCatalogFailure("mcp_selection_stale") }
      : { kind: "empty" };
  } catch {
    signal.throwIfAborted();
    return { kind: "failed", failure: mcpCatalogFailure("mcp_catalog_unavailable") };
  }
}

class StaleMcpSelection extends DiscoveryError {}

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
    private readonly selection: LocalTurnConfiguration["mcpTools"],
  ) {}

  private async discover(input: unknown, signal: AbortSignal) {
    const parsed = discoverySchema.safeParse(input);
    if (!parsed.success) throw new DiscoveryError("Invalid MCP discovery request.");
    const request = parsed.data;
    const scope = localMcpScope(this.approval.admission.run);
    const stale = new StaleMcpSelection();
    if (request.tool) {
      const { server, revision, tool } = request;
      if (!server || !revision) throw new DiscoveryError("Provide server, revision and tool from MCP search.");
      const selection = [{ server, revision, tool }];
      if (!scopeMcpCatalog(this.catalog, selection).length) throw stale;
      const live = await this.port.catalog(scope, signal, selection, true);
      const entry = scopeMcpCatalog(live, selection)[0]?.tools[0];
      if (!entry) throw stale;
      let schema: unknown;
      try {
        schema = JSON.parse(entry.schema ?? "");
      } catch {
        throw new DiscoveryError("Invalid MCP input schema.");
      }
      if (!schema || typeof schema !== "object" || Array.isArray(schema))
        throw new DiscoveryError("Invalid MCP input schema.");
      return discoveryResult({ server, revision, tool, description: entry.description, schema });
    }
    // Re-read host policy, including attached browser documents, without admitting
    // newly enabled tools into an already running turn.
    const live = scopeMcpCatalog(await this.port.catalog(scope, signal, this.selection), this.selection);
    const entries = this.catalog.flatMap(({ name: server, revision, tools }) => {
      const current = live.find(s => s.name === server && s.revision === revision);
      return tools.map(({ name: tool, description }) => {
        if (!current?.tools.some(t => t.name === tool)) throw stale;
        return { server, revision, tool, description };
      });
    });
    return searchTools(entries, request);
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
      signal.throwIfAborted();
      await this.assertReady();
      if (input.toolCall.toolName === "tool_discover") {
        this.dispatched.add(id);
        const content = await this.discover(input.toolCall.input, signal);
        signal.throwIfAborted();
        return { kind: "completed", output: { content } };
      }
      const call = McpCallSchema.parse(input.toolCall.input);
      const server = this.catalog.find(s => s.name === call.server && s.revision === call.revision);
      if (input.toolCall.toolName !== "mcp_call" || !server?.tools.some(t => t.name === call.tool))
        throw new StaleMcpSelection();
      await assertLocalToolApproved({ ...this.approval, input, schema: McpCallSchema });
      signal.throwIfAborted();
      const scope = localMcpScope(this.approval.admission.run);
      this.dispatched.add(id);
      const text = await this.port.call(scope, call, server.revision, signal);
      signal.throwIfAborted();
      return { kind: "completed", output: { content: text } };
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled", reason: "MCP call interrupted" };
      if (error instanceof StaleMcpSelection ||
          (input.toolCall.toolName === "tool_discover" && !(error instanceof DiscoveryError))) {
        return {
          kind: "failed", disposition: "recoverable",
          failure: mcpCatalogFailure(error instanceof StaleMcpSelection ? "mcp_selection_stale" : "mcp_catalog_unavailable"),
        };
      }
      return {
        kind: "failed", disposition: "recoverable",
        failure: input.toolCall.toolName === "tool_discover" && error instanceof DiscoveryError
          ? { code: "command_failed", message: error.message, retryable: false, correlationId: null, details: null }
          : toPublicProtocolError({
              code: "command_failed", retryable: false,
              details: { reason: this.dispatched.has(id) ? "mcp_call_unconfirmed" : "mcp_call_not_started" },
            }),
      };
    } finally {
      this.pending = undefined;
      complete();
    }
  }
}
