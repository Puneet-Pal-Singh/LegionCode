import { WorkerMailbox } from "./WorkerMailbox.js";
import { DelegationIdSchema, ItemIdSchema, ToolCallItemContentSchema, type ObservedDelegation, type Run, type JsonRecord } from "@repo/platform-protocol";
import type { ToolAuthorizationPort } from "@repo/runtime-kernel";
import type { CoreTool } from "ai";
import { codingToolRegistry } from "../tools/CodingToolRegistry.js";
import { childPathWindow, childReadWindow, restrictedInspectionPath } from "./CloudChildWindow.js";
import type { RuntimeToolGateway } from "./RuntimeToolGateway.js";

type Inspection = NonNullable<ObservedDelegation["inspection"]>;
type Observation = (event: ObservedDelegation) => Promise<void>;

// Do not offer content searches across arbitrary paths. Every content read
// needs its own file-specific policy decision, even in an auto-edit turn.
const allowed = ["list_files", "glob", "read_file"] as const;
function isAllowed(name: string): name is typeof allowed[number] {
  return allowed.some(tool => tool === name);
}

function safeInspection(name: typeof allowed[number], input: Record<string, unknown>) {
  const schema = codingToolRegistry.getDefinition(name)?.inputSchema;
  if (!schema?.safeParse(input).success || input.cursor !== undefined) return false;
  if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) ||
      Number(input.offset) > Number.MAX_SAFE_INTEGER - 1000)) return false;
  for (const value of [input.path, input.pattern]) {
    if (typeof value === "string" && restrictedInspectionPath(value)) return false;
  }
  return true;
}

export function cloudChildWorkspace(
  run: Run,
  available: Record<string, CoreTool>,
  authorization: ToolAuthorizationPort,
  gateway: RuntimeToolGateway,
  isCancelled: () => Promise<boolean>,
) {
  const tools: Record<string, CoreTool> = {};
  for (const name of allowed) {
    const tool = available[name];
    if (tool && tool.type !== "provider-defined" && !tool.execute) tools[name] = tool;
  }
  if (!tools.read_file) return;
  return {
    ...createChildCommands(),
    tools,
    open: gateway.openWorker.bind(gateway),
    closeWorker: (id: string) => gateway.closeWorker(id),
    close: () => gateway.closeWorkers(),
    async inspect(child: ObservedDelegation, id: string, name: string, args: unknown,
      signal: AbortSignal, observe: Observation, onRead?: (path: string) => void) {
      signal.throwIfAborted();
      if (!isAllowed(name) || !Object.hasOwn(tools, name)) throw new Error("Unavailable inspection");
      const record = (state: Inspection["state"]) =>
        observe({ ...child, inspection: { id, tool: name, state } });
      const parsed = ToolCallItemContentSchema.safeParse({ toolCallId: id, toolName: name, input: args });
      if (!parsed.success || !safeInspection(name, parsed.data.input)) {
        await record("denied");
        return "Invalid or restricted inspection. Do not retry this request.";
      }
      const decision = await authorization.authorize({
        run, itemId: ItemIdSchema.parse("itm_" + id.slice(9)), toolCall: parsed.data,
      });
      if (decision.status !== "authorized" || decision.toolCall.toolName !== name ||
          decision.toolCall.toolCallId !== id || !safeInspection(name, decision.toolCall.input)) {
        await record("denied");
        return "Inspection denied. Do not retry this request.";
      }
      signal.throwIfAborted();
      await record("running");
      let state: Inspection["state"] = "failed";
      try {
        signal.throwIfAborted();
        const result = await gateway.execute({
          workerCheckout: child.delegationId, taskId: id, toolName: name, toolInput: decision.toolCall.input,
          approval: null, signal, isCancelled: () => signal.aborted || isCancelled(),
        });
        signal.throwIfAborted();
        if (result.kind !== "completed" || result.result.status !== "DONE")
          return "Inspection failed. Report the limitation.";
        const content = result.result.output?.content;
        if (typeof content !== "string") return "Inspection failed. Missing text output.";
        const window = name === "read_file"
          ? childReadWindow(content, decision.toolCall.input)
          : childPathWindow(content, name === "list_files" ? 20 : Number(decision.toolCall.input.maxResults ?? 50),
              result.result.output?.metadata);
        if (window === undefined)
          return "Inspection failed. Invalid or oversized window. Narrow the request.";
        if (name === "read_file" && window !== "[BINARY_FILE_DETECTED]" && typeof decision.toolCall.input.path === "string")
          onRead?.(decision.toolCall.input.path);
        state = "completed";
        return window;
      } finally {
        await record(signal.aborted ? "interrupted" : state);
      }
    },
  };
}

type HostedWorkspace = NonNullable<ReturnType<typeof cloudChildWorkspace>>;
// Local nested workspaces own a single checkout and only implement close().
export type CloudChildWorkspace = Omit<HostedWorkspace, "closeWorker"> &
  Partial<Pick<HostedWorkspace, "closeWorker">>;

// Scoped to one parent attempt. Each asynchronous checkout remains bound
// to its immediate owner until its own inbox and terminal work finish.
export function createChildCommands() {
  type Enqueue = (messageId: string, text: string) => boolean | Promise<boolean>;
  const active = new Map<string, {
    childTurnId: string;
    controller: AbortController;
    enqueue: Enqueue;
    nested?: { name: string; parent: string };
  }>();
  const mailbox = new WorkerMailbox();
  type RootSend = { input: unknown; callId: string; active: () => boolean };
  return {
    mailbox,
    async sendActive(id: string, childTurnId: string, request: RootSend): Promise<JsonRecord> {
      const child = active.get(id);
      const parsed = DelegationIdSchema.safeParse(id);
      if (!parsed.success || !child || child.childTurnId !== childTurnId)
        return { error: "Inactive worker generation." };
      const current = () => active.get(id) === child && !child.controller.signal.aborted && request.active();
      return mailbox.sendFromRoot(parsed.data, childTurnId, request.callId, request.input, current,
        undefined, child.nested?.parent);
    },
    register(id: string, childTurnId: string, controller: AbortController, enqueue: Enqueue,
      nested?: { name: string; parent: string }) {
      if (active.has(id)) throw new Error("Duplicate worker registration");
      if (nested && (nested.parent === id || childTurnId !== id + "_1"))
        throw new Error("Invalid nested worker registration");
      const nestedId = nested && DelegationIdSchema.parse(id);
      const unlink = nested && mailbox.linkChild(nested.parent, controller);
      const registration = { childTurnId, controller, enqueue, nested };
      active.set(id, registration);
      // Stop can interrupt checkout before activation. Keep the admitted name
      // even when the worker never becomes available for delivery.
      if (nested && nestedId) mailbox.rememberName(nested.name, nestedId);
      return () => {
        unlink?.();
        return active.get(id) === registration && active.delete(id);
      };
    },
    message(id: string, childTurnId: string, messageId: string, text: string) {
      const child = active.get(id);
      if (!child || child.childTurnId !== childTurnId || child.controller.signal.aborted) return false;
      return child.enqueue(messageId, text);
    },
    interrupt(id: string, childTurnId: string) {
      const child = active.get(id);
      if (child?.childTurnId !== childTurnId) return false;
      child.controller.abort();
      return true;
    },
    listNested() {
      return [...active].flatMap(([agent_id, worker]) => worker.nested && !worker.controller.signal.aborted &&
        mailbox.nestedActive(agent_id, worker.childTurnId, worker.nested.parent)
        ? [{ agent_id, ...worker.nested, status: "working" }] : []);
    },
    controlNested(name: string, id?: string, request?: RootSend): JsonRecord | Promise<JsonRecord> | undefined {
      if (!id) return;
      const worker = active.get(id);
      if (!worker?.nested) return;
      if (name === "interrupt_agent") return { agent_id: id, requested: this.interrupt(id, worker.childTurnId) };
      if (name !== "send_message") return { error: "Collect nested reports through the owning agent." };
      return request ? this.sendActive(id, worker.childTurnId, request) : { error: "Invalid worker message." };
    },
  };
}
