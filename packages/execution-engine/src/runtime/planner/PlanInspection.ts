import {
  ItemIdSchema, ToolCallItemContentSchema, UsageCostSnapshotSchema,
  UserInputRequestSchema, type ToolCallItemContent,
} from "@repo/platform-protocol";
import type { CoreMessage, CoreTool } from "ai";
import {
  PLAN_INSPECTION_TOOLS,
  isPlanInspectionTool,
} from "@repo/runtime-kernel/ports";
import type { ProviderCallInput, ProviderPort } from "@repo/runtime-kernel";
import { parseNativeQuestions } from "../tools/NativeQuestionTool.js";
import {
  collectPlanClarifications, type PlanInspectionReport, type PlanQuestion,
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
  scope: Pick<ProviderCallInput, "run" | "turn" | "runAttemptId">,
  complete: (
    report: PlanInspectionReport,
    options: PlanRequestOptions,
  ) => Promise<{
    itemId: import("@repo/platform-protocol").ItemId;
    output: string;
  }>,
  onSuperseded: () => void,
): ProviderPort {
  const questions: PlanQuestion[] = [];
  const itemIds = new Set<string>([`itm_${scope.turn.id.slice(4)}_plan`]);
  const measuredBatches = new Set<string>();
  const calls = new Map<string, ToolCallItemContent>();
  return {
    enqueueThreadInput: inspector.enqueueThreadInput.bind(inspector),
    hasQueuedToolCalls: inspector.hasQueuedToolCalls.bind(inspector),
    hasPendingThreadInputs: inspector.hasPendingThreadInputs.bind(inspector),
    flushThreadInputs() {
      // The kernel calls this port only after rejecting completion. Invalidate
      // the candidate even if flushing fails or Stop wins before the next step.
      onSuperseded();
      return inspector.flushThreadInputs();
    },
    async generateNext(input) {
      if (input.run.id !== scope.run.id || input.turn.id !== scope.turn.id ||
          input.turn.threadId !== scope.run.threadId || input.turn.runId !== scope.run.id ||
          input.runAttemptId !== scope.runAttemptId || input.run.workspaceId !== scope.run.workspaceId)
        throw new Error("Plan inspection scope changed");
      // Inspector prose is intermediate evidence. A streamed preview would
      // create another assistant item before the canonical Plan answer.
      const step = await inspector.generateNext({ ...input, onVisibleDelta: undefined });
      if (step.kind === "tool_call") {
        const itemId = ItemIdSchema.parse(step.itemId);
        const content = ToolCallItemContentSchema.parse(step.content);
        const { toolCallId, toolName, callBatchId } = content;
        const usage = UsageCostSnapshotSchema.optional().parse(step.usage);
        if (itemIds.has(itemId) || calls.has(toolCallId) ||
            questions.some(question => question.requestId === toolCallId) ||
            (step.callBatchId !== undefined && step.callBatchId !== callBatchId))
          throw new Error("Invalid Plan tool identity");

        // A native batch carries usage on its first call only. Questions
        // never enter the workspace allowlist or inspection evidence map.
        let userInput: typeof step.userInput;
        if (toolName === "request_user_input") {
          const expected = parseNativeQuestions(content.input);
          const form = UserInputRequestSchema.parse(step.userInput);
          if (!expected || JSON.stringify(form) !== JSON.stringify(expected) ||
              !callBatchId || (!usage && !measuredBatches.has(callBatchId)))
            throw new Error("Invalid Plan clarification");
          questions.push({ itemId, requestId: toolCallId, form });
          userInput = form;
        } else {
          if (step.userInput !== undefined || !isPlanInspectionTool(toolName))
            throw new Error("Tool unavailable in Plan");
          calls.set(toolCallId, content);
        }
        itemIds.add(itemId);
        if (usage && callBatchId) measuredBatches.add(callBatchId);
        return { kind: step.kind, itemId, content, userInput, usage, callBatchId };
      }
      if (inspector.buildResult().stopReason === "budget_exceeded")
        throw new Error("Plan inspection exceeded its budget");
      const evidence = selectPlanEvidence(input, calls, step.output);
      const findings = [step.output, ...evidence].join("\n\n");
      // Inspection and proposal generation are separate billed requests.
      // Keep their measurements distinct even when Stop interrupts synthesis.
      if (step.usage) await input.onIntermediateUsage?.(step.usage);
      input.signal?.throwIfAborted();
      const clarifications = collectPlanClarifications(questions, calls, input.toolResults);
      // PlannerService delivers its measurement synchronously. Start the append
      // there and join it even if Stop prevents the proposal from returning.
      let settlement: ReturnType<KernelAgenticProvider["settleUsage"]> | undefined;
      let answer;
      try {
        answer = await complete({ findings, clarifications }, {
          signal: input.signal,
          turnId: input.turn.id,
          onUsage: receipt => {
            if (settlement) throw new Error("Duplicate Plan synthesis receipt");
            settlement = inspector.settleUsage(input, receipt);
          },
        });
      } finally {
        const failure = await settlement;
        if (failure) throw failure.error;
      }
      if (!settlement) throw new Error("Missing Plan synthesis usage");
      input.signal?.throwIfAborted();
      return { kind: "complete", ...answer };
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
