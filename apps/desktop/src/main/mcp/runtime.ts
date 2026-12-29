import { setImmediate as nextTurn } from "node:timers/promises";
import { parsePullRequestCommand, type PullRequestPort } from "@legioncode/execution-engine/runtime/tools/PullRequestTools";
import { z } from "zod";
import { LocalTurnConfigurationSchema, ProviderIdSchema, WorkspaceIdSchema, type LocalTurnConfiguration } from "@repo/platform-protocol";
import { scopeMcpCatalog, type LocalMcpPort, type LocalMcpScope } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import { McpCallSchema } from "@legioncode/execution-engine/runtime/tools/McpCallTool";
import { MAX_MCP_TIMEOUT_MS, server, tool } from "../../shared/mcp";
import type { DesktopBrowserHost } from "../desktop-browser-host";
import type { ServerStore } from "./store";

// Private utility process protocol. Renderer IPC has no call operation.
const catalog = z.array(server.pick({ name: true, revision: true, tools: true }).extend({
  tools: z.array(tool.partial({ schema: true })).max(200),
}).strict()).max(32);
const id = z.string().uuid();
const scope = z.object({ workspaceId: WorkspaceIdSchema, providerId: ProviderIdSchema, agentId: z.literal("native") }).strict();
const catalogRequest = z.object({ type: z.literal("mcp-catalog"), id, scope, includeSchema: z.boolean(), tools: LocalTurnConfigurationSchema.shape.mcpTools });
const request = z.discriminatedUnion("type", [
  catalogRequest,
  z.object({ type: z.literal("github-pr"), id, action: z.string(), input: z.record(z.unknown()) }).strict(),
  z.object({ type: z.literal("mcp-call"), id, scope, revision: id, input: McpCallSchema }),
  z.object({ type: z.literal("mcp-cancel"), id }),
]);
const response = z.object({ type: z.literal("mcp-result"), id, result: z.union([catalog, z.string(), z.null()]) });
export type Request = z.infer<typeof request>;
type Response = z.infer<typeof response>;

export function createMcpHost(store: ServerStore, send: (message: Response) => void, browser?: DesktopBrowserHost, pullRequests?: PullRequestPort) {
  const active = new Map<string, AbortController>();
  async function execute(message: Request, signal: AbortSignal) {
    signal.throwIfAborted();
    if (message.type === "mcp-catalog") {
      const selection = message.tools;
      const entries = store.forAgent(message.scope).filter(s => s.tools.length).map(({ name, revision, tools }) => ({ name, revision, tools }));
      for (const revision of new Set(selection?.map(ref => ref.revision))) {
        const page = browser?.findWebMcp(revision)?.snapshot;
        if (page) entries.push({ name: page.name, revision, tools: page.tools });
      }
      const scoped = scopeMcpCatalog(entries, selection);
      if (message.includeSchema) return selection?.length === 1 ? scoped : null;
      return scoped.map(({ name, revision, tools }) => ({
        name, revision, tools: tools.map(({ name, description }) => ({ name, description })),
      }));
    }
    if (message.type === "github-pr")
      return pullRequests ? pullRequests(parsePullRequestCommand(message.action, message.input), signal) : null;
    if (message.type !== "mcp-call") return null;
    const { input, revision } = message;
    if (input.revision !== revision) return null;
    const document = browser?.findWebMcp(revision);
    if (document) return document.invoke(input, revision, signal);
    return store.call(message.scope, revision, input, AbortSignal.any([signal, store.gatewaySignal]));
  }
  return {
    handle(value: unknown) {
      const parsed = request.safeParse(value);
      if (!parsed.success) return false;
      const { id, type } = parsed.data;
      if (type === "mcp-cancel") active.get(id)?.abort();
      else if (!active.has(id)) {
        const controller = new AbortController();
        active.set(id, controller);
        void execute(parsed.data, controller.signal).catch(() => null).then(result => {
          active.delete(id);
          try { send({ type: "mcp-result", id, result }); } catch { /* process closed */ }
        });
      }
      return true;
    },
    close() { for (const controller of active.values()) controller.abort(); },
  };
}

export class McpRuntimeClient implements LocalMcpPort {
  // Each profile's utility process owns its client. Only combine reads queued
  // before dispatch: the host can revoke a grant while a reply is in transit.
  private readonly queued = new Map<string, {
    controller: AbortController;
    readers: number;
    result: Promise<Response["result"]>;
  }>();
  private readonly pending = new Map<string, (value: Response["result"]) => void>();
  constructor(private readonly post: (message: Request) => void) {}

  handle(value: unknown) {
    const parsed = response.safeParse(value);
    if (!parsed.success) return false;
    this.pending.get(parsed.data.id)?.(parsed.data.result);
    return true;
  }

  async catalog(scope: LocalMcpScope, signal: AbortSignal, tools?: LocalTurnConfiguration["mcpTools"], includeSchema = false) {
    signal.throwIfAborted();
    const message = catalogRequest.parse({ type: "mcp-catalog", scope, tools, includeSchema, id: crypto.randomUUID() });
    const key = JSON.stringify([message.scope, message.tools, message.includeSchema]);
    let read = this.queued.get(key);
    if (!read) {
      const controller = new AbortController();
      const result = nextTurn(undefined, { signal: controller.signal }).then(() => {
        this.queued.delete(key);
        return this.send(message, controller.signal);
      });
      read = { controller, readers: 0, result };
      this.queued.set(key, read);
    }
    read.readers++;
    let cancel: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const result = await Promise.race([read.result, cancelled]);
      signal.throwIfAborted();
      return catalog.parse(result);
    } finally {
      signal.removeEventListener("abort", cancel!);
      if (--read.readers === 0 && signal.aborted) {
        if (this.queued.get(key) === read) this.queued.delete(key);
        read.controller.abort();
      }
    }
  }

  async call(scope: LocalMcpScope, input: z.infer<typeof McpCallSchema>, revision: string, signal: AbortSignal) {
    return z.string().parse(await this.send({ type: "mcp-call", scope, id: crypto.randomUUID(), input, revision }, signal));
  }

  readonly pullRequests: PullRequestPort = async ({ action, ...input }, signal) =>
    z.string().max(4096).parse(await this.send({ type: "github-pr", id: crypto.randomUUID(), action, input }, signal));

  private send(message: Request, signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<Response["result"]>(resolve => {
      const { id } = message;
      const cancel = () => {
        try { this.post({ type: "mcp-cancel", id }); } catch { /* parent gone */ }
      };
      const finish = (result: Response["result"]) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        this.pending.delete(id);
        resolve(result);
      };
      // Wait for transport cleanup after Stop, even though the result is discarded.
      const timer = setTimeout(() => { cancel(); finish(null); },
        message.type === "mcp-call" || message.type === "github-pr" ? MAX_MCP_TIMEOUT_MS * 3 + 16000 : 3000);
      this.pending.set(id, finish);
      signal.addEventListener("abort", cancel, { once: true });
      try { this.post(message); } catch { finish(null); }
    });
  }
}
