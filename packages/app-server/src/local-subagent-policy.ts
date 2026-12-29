import { randomUUID } from "node:crypto";
import { isLocalChildTool } from "@legioncode/execution-engine/runtime/desktop/LocalChildTools";
import { isPrivatePlanPath } from "@legioncode/execution-engine/runtime/planner/PlanInspectionPath";
import { isSubagentSource, ItemIdSchema, ToolCallIdSchema, type Run } from "@repo/platform-protocol";
import type { ToolAuthorizationPort } from "@repo/runtime-kernel";

export function eligibleChildPath(path: string, directory: boolean) {
  if (directory && path === ".") return true;
  if (!path || path.length > 500 || isPrivatePlanPath(path)) return false;
  // Apply the protocol's private-component exclusions to directories too.
  return isSubagentSource(directory ? path + "/index.ts" : path);
}

export function createChildPolicy(run: Run, policy: ToolAuthorizationPort) {
  const denied = {
    status: "rejected", code: "tool_policy_denied",
    reason: "Child inspection requires an eligible path and an explicit policy allow.",
  } as const;
  const authorization: ToolAuthorizationPort = {
    async authorize(request) {
      const { toolCall, run: current } = request;
      const { toolName, input } = toolCall;
      const path = input.path ?? ".";
      if (current.id !== run.id || current.threadId !== run.threadId ||
          current.workspaceId !== run.workspaceId || current.userId !== run.userId ||
          current.permissionProfileId !== run.permissionProfileId || current.mode !== "plan" ||
          current.executionCapability !== "repository" || !isLocalChildTool(toolName) ||
          typeof path !== "string" || !eligibleChildPath(path, toolName !== "read_file")) return denied;
      if (toolName === "glob" && (typeof input.pattern !== "string" ||
          !/^[\w.*?/-]+$/u.test(input.pattern) || isPrivatePlanPath(input.pattern) ||
          input.pattern.split("/").some(segment => !segment || segment.startsWith(".")))) return denied;
      const decision = await policy.authorize({
        ...request, toolCall: { ...toolCall, input: { ...input, path } },
      });
      if (decision.status !== "authorized" || decision.toolCall.toolName !== toolName ||
          decision.toolCall.toolCallId !== toolCall.toolCallId || decision.toolCall.input.path !== path) return denied;
      return decision;
    },
  };

  // These are policy probes, never executions or synthetic lifecycle events.
  // A directory grant cannot stand in for a descendant's read decision.
  async function permits(path: string, directory: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!eligibleChildPath(path, directory)) return false;
    const decision = await authorization.authorize({
      run, itemId: ItemIdSchema.parse("itm_" + randomUUID()),
      toolCall: {
        toolCallId: ToolCallIdSchema.parse("toolcall_" + randomUUID()),
        toolName: directory ? "list_files" : "read_file", input: { path },
      },
    });
    signal.throwIfAborted();
    return decision.status === "authorized";
  }
  return { authorization, permits };
}
