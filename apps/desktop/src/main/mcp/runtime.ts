import { z } from "zod";
import { LocalTurnConfigurationSchema, ProviderIdSchema, WorkspaceIdSchema, type LocalTurnConfiguration } from "@repo/platform-protocol";
import { scopeMcpCatalog, type LocalMcpPort, type LocalMcpScope } from "@legioncode/execution-engine/runtime/desktop/LocalMcpWorker";
import { McpCallSchema } from "@legioncode/execution-engine/runtime/tools/McpCallTool";
import { MAX_MCP_TIMEOUT_MS, server } from "../../shared/mcp";
import type { DesktopBrowserHost } from "../desktop-browser-host";
import type { ServerStore } from "./store";
import { invoke } from "./connection";

// Private utility process protocol. Renderer IPC has no call operation.
const catalog = z.array(server.pick({ name: true, revision: true, tools: true }).strict()).max(32);
const id = z.string().uuid();
const scope = z.object({ workspaceId: WorkspaceIdSchema, providerId: ProviderIdSchema, agentId: z.literal("native") }).strict();
const request = z.discriminatedUnion("type", [
  z.object({ type: z.literal("mcp-catalog"), id, scope, tools: LocalTurnConfigurationSchema.shape.mcpTools }),
  z.object({ type: z.literal("mcp-call"), id, scope, revision: id, input: McpCallSchema }),
  z.object({ type: z.literal("mcp-cancel"), id }),
]);
const response = z.object({ type: z.literal("mcp-result"), id, result: z.union([catalog, z.string(), z.null()]) });
export type Request = z.infer<typeof request>;
type Response = z.infer<typeof response>;

export function createMcpHost(store: ServerStore, send: (message: Response) => void, browser?: DesktopBrowserHost) {
  const active = new Map<string, AbortController>();
  async function execute(message: Request, signal: AbortSignal) {
    if (!store.gatewayEnabled) return message.type === "mcp-catalog" ? [] : null;
    signal = AbortSignal.any([signal, store.gatewaySignal]);
    signal.throwIfAborted();
    if (message.type === "mcp-catalog") {
      const selection = message.tools;
      const entries = store.forAgent(message.scope).filter(s => s.tools.length).map(({ name, revision, tools }) => ({ name, revision, tools }));
      for (const revision of new Set(selection?.map(ref => ref.revision))) {
        const page = browser?.findWebMcp(revision)?.snapshot;
        if (page) entries.push({ name: page.name, revision, tools: page.tools });
      }
      return scopeMcpCatalog(entries, selection);
    }
    if (message.type !== "mcp-call") return null;
    const { input, revision } = message;
    const document = browser?.findWebMcp(revision);
    if (document) return document.invoke(input, revision, signal);
    const entry = store.forAgent(message.scope).find(s => s.name === input.server && s.revision === revision);
    if (!entry?.tools.some(t => t.name === input.tool)) return null;
    return store.use(entry, revoked => invoke(entry, input.tool, input.arguments, AbortSignal.any([signal, revoked])));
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
  private readonly pending = new Map<string, (value: Response["result"]) => void>();
  constructor(private readonly post: (message: Request) => void) {}

  handle(value: unknown) {
    const parsed = response.safeParse(value);
    if (!parsed.success) return false;
    this.pending.get(parsed.data.id)?.(parsed.data.result);
    return true;
  }

  async catalog(scope: LocalMcpScope, signal: AbortSignal, tools?: LocalTurnConfiguration["mcpTools"]) {
    return catalog.parse(await this.send({ type: "mcp-catalog", scope, tools, id: crypto.randomUUID() }, signal));
  }

  async call(scope: LocalMcpScope, input: z.infer<typeof McpCallSchema>, revision: string, signal: AbortSignal) {
    return z.string().parse(await this.send({ type: "mcp-call", scope, id: crypto.randomUUID(), input, revision }, signal));
  }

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
        message.type === "mcp-call" ? MAX_MCP_TIMEOUT_MS * 2 + 16000 : 3000);
      this.pending.set(id, finish);
      signal.addEventListener("abort", cancel, { once: true });
      try { this.post(message); } catch { finish(null); }
    });
  }
}
