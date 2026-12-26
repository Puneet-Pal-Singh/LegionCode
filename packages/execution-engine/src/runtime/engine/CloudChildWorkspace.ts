import { ItemIdSchema, ToolCallItemContentSchema, type ObservedDelegation, type Run } from "@repo/platform-protocol";
import type { ToolAuthorizationPort } from "@repo/runtime-kernel";
import type { CoreTool } from "ai";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import { codingToolRegistry } from "../tools/CodingToolRegistry.js";
import { childPathWindow, childReadWindow } from "./CloudChildWindow.js";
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
    if (typeof value !== "string") continue;
    if (!value.trim() || value !== value.trim() || isPrivatePlanPath(value) ||
        /^(?:[a-z]:|\/)|[\\\x00-\x1f\x7f]|(?:^|\/)\.\.(?:\/|$)/i.test(value)) return false;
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
  const active = new Map<string, AbortController>();
  return {
    tools,
    register(id: string, controller: AbortController) {
      active.set(id, controller);
      return () => active.delete(id);
    },
    interrupt(id: string) {
      const controller = active.get(id);
      if (!controller) return false;
      controller.abort();
      return true;
    },
    async inspect(child: ObservedDelegation, id: string, name: string, args: unknown,
      signal: AbortSignal, observe: Observation) {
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
          taskId: id, toolName: name, toolInput: decision.toolCall.input,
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
        state = "completed";
        return window;
      } finally {
        await record(signal.aborted ? "interrupted" : state);
      }
    },
  };
}

export type CloudChildWorkspace = NonNullable<ReturnType<typeof cloudChildWorkspace>>;
