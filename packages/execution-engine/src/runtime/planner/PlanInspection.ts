import { UserInputRequestSchema, type ToolCallItemContent } from "@repo/platform-protocol";
import type { CoreMessage, CoreTool } from "ai";
import {
  PLAN_INSPECTION_TOOLS,
  isPlanInspectionTool,
  isAgentTool,
} from "@repo/runtime-kernel/ports";
import { RuntimeKernelError, type ProviderPort } from "@repo/runtime-kernel";
import { parseNativeQuestions } from "../tools/NativeQuestionTool.js";
import {
  collectPlanClarifications,
  type PlanInspectionReport,
  type PlanQuestion,
} from "./PlanClarifications.js";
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
    report: PlanInspectionReport,
    options: PlanRequestOptions,
  ) => Promise<{
    itemId: import("@repo/platform-protocol").ItemId;
    output: string;
  }>,
): ProviderPort {
  const questions: PlanQuestion[] = [];
  const calls = new Map<string, ToolCallItemContent>();
  return {
    stopAgents: inspector.stopAgents.bind(inspector),
    spawnAgents: inspector.spawnAgents.bind(inspector),
    enqueueThreadInput: inspector.enqueueThreadInput.bind(inspector),
    hasQueuedToolCalls: inspector.hasQueuedToolCalls.bind(inspector),
    hasPendingThreadInputs: inspector.hasPendingThreadInputs.bind(inspector),
    flushThreadInputs: inspector.flushThreadInputs.bind(inspector),
    async generateNext(input) {
      // Inspector prose is intermediate evidence. A streamed preview would
      // create another assistant item before the canonical Plan answer.
      const step = await inspector.generateNext({ ...input, onVisibleDelta: undefined });
      if (step.kind === "tool_call") {
        const { toolName, input: args } = step.content;
        let userInput: typeof step.userInput;
        if (toolName === "request_user_input" || toolName === "read_chat" || toolName === "wait_for_chat") {
          const form = UserInputRequestSchema.safeParse(step.userInput);
          const expected = toolName === "request_user_input" ? parseNativeQuestions(args) : inspector.chatRequest(toolName, args);
          if (!form.success || !expected || JSON.stringify(form.data) !== JSON.stringify(expected))
            throw new RuntimeKernelError("invalid_tool_input", "Invalid Plan question or chat target.");
          // Replay verifies every settled request, including read-only chat
          // exchanges. Neither kind is a checkout observation.
          questions.push({ itemId: step.itemId, requestId: step.content.toolCallId, form: form.data });
          userInput = form.data;
        } else if (step.userInput !== undefined) {
          throw new RuntimeKernelError("invalid_tool_input", "Unexpected Plan question form.");
        } else if (isPlanInspectionTool(toolName)) {
          calls.set(step.content.toolCallId, step.content);
        } else if (!isAgentTool(toolName)) {
          throw new RuntimeKernelError("tool_policy_denied", "Tool unavailable in Plan.");
        }
        // Child reports inform the inspector but are never checkout evidence.
        // Only the structured answer is a user-facing assistant item.
        return {
          kind: step.kind,
          itemId: step.itemId,
          content: step.content,
          userInput,
          usage: step.usage,
          callBatchId: step.callBatchId,
        };
      }
      if (inspector.buildResult().stopReason === "budget_exceeded")
        throw new Error("Plan inspection exceeded its budget");
      const evidence = selectPlanEvidence(input, calls, step.output);
      const findings = [step.output, ...evidence].join("\n\n");
      // Inspection and proposal generation are separate billed requests.
      // Keep their measurements distinct even when Stop interrupts synthesis.
      if (step.usage) await input.onIntermediateUsage?.(step.usage);
      input.signal?.throwIfAborted();
      let usage = input.onIntermediateUsage ? undefined : step.usage;
      const clarifications = collectPlanClarifications(questions, input.toolResults);
      const answer = await complete({ findings, clarifications }, {
        signal: input.signal,
        turnId: input.turn.id,
        onUsage: receipt => { usage = inspector.recordUsage(input, receipt); },
      });
      input.signal?.throwIfAborted();
      return { kind: "complete", ...answer, usage };
    },
  };
}

// Keep the exact source call and flag incomplete observations. The manifest
// identifies the checkout, but does not prove that a file was unmodified.
function selectPlanEvidence(
  input: Parameters<ProviderPort["generateNext"]>[0],
  calls: ReadonlyMap<string, ToolCallItemContent>,
  summary: string,
): string[] {
  const query = (input.context.instructions + "\n" + summary).toLowerCase();
  const terms = [...new Set(query.match(/[\p{L}\p{N}_-]{4,}/gu))].slice(0, 64);
  const distinct = new Map<string, { score: number; text: string; index: number }>();
  for (const [index, result] of input.toolResults.entries()) {
    const call = calls.get(result.toolCallId);
    if (!call) continue;
    const { path, offset, byteColumn, pattern } = call.input;
    const metadata = result.output.metadata;
    const partial = result.output.partial === true || result.output.truncated === true ||
      (metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
        (metadata.truncated === true || metadata.partial === true));
    const content = result.failure?.message ?? result.output.content;
    if (typeof content !== "string") continue;
    const source = JSON.stringify({
      tool: call.toolName, path, offset, byteColumn,
      pattern: typeof pattern === "string" ? pattern.slice(0, 200) : undefined,
      checkoutHead: input.workspace?.headSha,
      status: result.failure?.code ?? (partial ? "partial" : "observed"),
    });
    const excerpt = content.slice(0, Math.max(160, 1460 - source.length - result.toolCallId.length));
    const lower = excerpt.toLowerCase();
    const key = JSON.stringify([source, pattern, content]);
    const named = typeof path === "string" && path.length > 1 && query.includes(path.toLowerCase());
    const score = (named ? 100 : 0) + (result.failure || partial ? 8 : 0) +
      terms.filter(term => lower.includes(term)).length;
    distinct.set(key, {
      index, score,
      text: [result.toolCallId, source, excerpt, content.length > excerpt.length ? "[excerpt]" : ""]
        .filter(Boolean).join("\n"),
    });
  }
  const selected = [...distinct.values()]
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, 6)
    .sort((a, b) => a.index - b.index);
  const evidence = selected.map(item => item.text);
  if (distinct.size > selected.length)
    evidence.push(`[${distinct.size - selected.length} additional observations omitted]`);
  return evidence;
}
