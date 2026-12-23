import type { CoreMessage, CoreTool } from "ai";
import {
  PLAN_INSPECTION_TOOLS,
  isPlanInspectionTool,
} from "@repo/runtime-kernel/ports";
import type { ProviderPort } from "@repo/runtime-kernel";
import type { PlanRequestOptions } from "./PlannerService.js";
import type { KernelAgenticProvider } from "../engine/KernelAgenticProvider.js";
import { getCodingCoreToolRegistry } from "../tools/CodingToolRegistry.js";

export function planTools(): Record<string, CoreTool> {
  const tools: Record<string, CoreTool> = {};
  const registry = getCodingCoreToolRegistry();
  for (const id of PLAN_INSPECTION_TOOLS) {
    const tool = registry[id];
    if (!tool || tool.type === "provider-defined" || tool.execute)
      throw new Error(
        "Plan requires registered, kernel-dispatched inspection tools",
      );
    tools[id] = tool;
  }
  return tools;
}

// Keep the original tool transcript in the inspection loop. Only conversation
// text and the resulting findings belong in the structured planner request.
export function planHistory(
  messages: readonly CoreMessage[],
  prompt: string,
): string {
  const history: string[] = [];
  let remaining = 12000;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const message = messages[i]!;
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("\n");
    if (
      !text.trim() ||
      (i === messages.length - 1 && message.role === "user" && text === prompt)
    )
      continue;
    const line = message.role + ": " + text.slice(-Math.min(4000, remaining));
    remaining -= line.length;
    history.unshift(line);
  }
  return history.join("\n");
}

export function structuredPlanProvider(
  inspector: KernelAgenticProvider,
  complete: (
    findings: string,
    options: PlanRequestOptions,
  ) => Promise<{
    itemId: import("@repo/platform-protocol").ItemId;
    output: string;
  }>,
): ProviderPort {
  return {
    enqueueThreadInput: inspector.enqueueThreadInput.bind(inspector),
    hasQueuedToolCalls: inspector.hasQueuedToolCalls.bind(inspector),
    hasPendingThreadInputs: inspector.hasPendingThreadInputs.bind(inspector),
    flushThreadInputs: inspector.flushThreadInputs.bind(inspector),
    async generateNext(input) {
      // Inspector prose is intermediate evidence. A streamed preview would
      // create another assistant item before the canonical Plan answer.
      const step = await inspector.generateNext({ ...input, onVisibleDelta: undefined });
      if (step.kind === "tool_call") {
        if (!isPlanInspectionTool(step.content.toolName))
          throw new Error("Tool unavailable in Plan");
        // Only the structured answer is a user-facing assistant item.
        return {
          kind: step.kind,
          itemId: step.itemId,
          content: step.content,
          usage: step.usage,
          callBatchId: step.callBatchId,
        };
      }
      if (inspector.buildResult().stopReason === "budget_exceeded")
        throw new Error("Plan inspection exceeded its budget");
      const evidence = input.toolResults
        .filter(
          (result) =>
            !result.failure && typeof result.output.content === "string",
        )
        .slice(-6)
        .map((result) => String(result.output.content).slice(0, 1500));
      const findings = [step.output, ...evidence].join("\n\n");
      // Inspection and proposal generation are separate billed requests.
      // Keep their measurements distinct even when Stop interrupts synthesis.
      if (step.usage) await input.onIntermediateUsage?.(step.usage);
      input.signal?.throwIfAborted();
      let usage = input.onIntermediateUsage ? undefined : step.usage;
      const answer = await complete(findings, {
        signal: input.signal,
        turnId: input.turn.id,
        onUsage: receipt => { usage = inspector.recordUsage(input, receipt); },
      });
      input.signal?.throwIfAborted();
      return { kind: "complete", ...answer, usage };
    },
  };
}
