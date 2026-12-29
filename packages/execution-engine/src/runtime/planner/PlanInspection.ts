import {
  ItemIdSchema, ToolCallItemContentSchema,
  UserInputRequestSchema, type ToolCallItemContent,
} from "@repo/platform-protocol";
import type { CoreMessage, CoreTool } from "ai";
import {
  PLAN_INSPECTION_TOOLS,
  isPlanInspectionTool,
} from "@repo/runtime-kernel/ports";
import type { AcceptedThreadInput, ProviderCallInput, ProviderPort, ToolResult } from "@repo/runtime-kernel";
import { parseNativeQuestions } from "../tools/NativeQuestionTool.js";
import {
  collectPlanClarifications, type PlanInspectionReport, type PlanQuestion, type PlanSteering,
} from "./PlanClarifications.js";
import type { PlanRequestOptions } from "./PlannerService.js";
import type { KernelAgenticProvider } from "../engine/KernelAgenticProvider.js";
import { RuntimeWorkspaceScope, RuntimeWorkspaceScopeError } from "../engine/RuntimeWorkspaceScope.js";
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
  const pending = new Map<string, AcceptedThreadInput>();
  const steering: PlanSteering[] = [];
  return {
    spawnAgents: inspector.spawnAgents.bind(inspector),
    enqueueThreadInput(accepted) {
      inspector.enqueueThreadInput(accepted);
      pending.set(accepted.inputId, accepted);
    },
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
      const publish = input.onResponseUsage;
      if (!publish) throw new Error("Missing Plan usage sink");
      let measured = false;
      const step = await inspector.generateNext({
        ...input,
        onVisibleDelta: undefined,
        async onThreadInputsApplied(inputs) {
          if (!input.onThreadInputsApplied) throw new Error("Missing Plan input settlement");
          await input.onThreadInputsApplied(inputs);
          for (const receipt of inputs) {
            const accepted = pending.get(receipt.inputId);
            if (!accepted || accepted.acceptedSequence !== receipt.acceptedSequence)
              throw new Error("Plan steering does not match accepted input");
            steering.push({ ...receipt, message: accepted.message });
            pending.delete(receipt.inputId);
          }
        },
        onResponseUsage: async usage => {
          await publish(usage);
          measured = true;
        },
      });
      if (step.kind === "tool_call") {
        const itemId = ItemIdSchema.parse(step.itemId);
        const content = ToolCallItemContentSchema.parse(step.content);
        const { toolCallId, toolName, callBatchId } = content;
        if (itemIds.has(itemId) || calls.has(toolCallId) ||
            questions.some(question => question.requestId === toolCallId) ||
            (step.callBatchId !== undefined && step.callBatchId !== callBatchId))
          throw new Error("Invalid Plan tool identity");

        // Only the first call in a batch observes its receipt. Questions
        // never enter the workspace allowlist or inspection evidence map.
        let userInput: typeof step.userInput;
        if (toolName === "request_user_input" || toolName === "read_chat" || toolName === "wait_for_chat") {
          const expected = toolName === "request_user_input" ? parseNativeQuestions(content.input) : inspector.chatRequest(toolName, content.input);
          const form = UserInputRequestSchema.parse(step.userInput);
          if (!expected || JSON.stringify(form) !== JSON.stringify(expected) ||
              !callBatchId || (!measured && !measuredBatches.has(callBatchId)))
            throw new Error("Invalid Plan clarification");
          questions.push({ itemId, requestId: toolCallId, form });
          userInput = form;
        } else {
          if (step.userInput !== undefined || (toolName !== "spawn_agents" && !isPlanInspectionTool(toolName)))
            throw new Error("Tool unavailable in Plan");
          calls.set(toolCallId, content);
        }
        itemIds.add(itemId);
        if (measured && callBatchId) measuredBatches.add(callBatchId);
        return { kind: step.kind, itemId, content, userInput, callBatchId };
      }
      if (inspector.buildResult().stopReason === "budget_exceeded")
        throw new Error("Plan inspection exceeded its budget");
      const evidence = selectPlanEvidence(input, calls);
      const findings = ["Inspector summary (unverified)", JSON.stringify(step.output), "Tool observations", ...evidence].join("\n\n");
      input.signal?.throwIfAborted();
      const clarifications = collectPlanClarifications(questions, calls, input.toolResults);
      let measuredSynthesis = false;
      const answer = await complete({ findings, clarifications, steering }, {
        signal: input.signal,
        turnId: input.turn.id,
        onUsage: async receipt => {
          if (measuredSynthesis) throw new Error("Duplicate Plan synthesis receipt");
          measuredSynthesis = true;
          const failure = await inspector.settleUsage(input, receipt);
          if (failure) throw failure.error;
        },
      });
      if (!measuredSynthesis) throw new Error("Missing Plan synthesis usage");
      input.signal?.throwIfAborted();
      return { kind: "complete", ...answer };
    },
  };
}

// Both read adapters number the returned lines. The hosted transport can
// retain only the formatted window, and its byte cap can cut that window short.
function readWindow(content: string, path: string, offset: number) {
  const prefix = `[read_file] path=${path} offset=${offset} `;
  if (!content.startsWith(prefix)) return;
  const [header = "", ...lines] = content.slice(prefix.length).split("\n");
  const match = /^limit=\d+ returnedLines=(\d+) totalLines=(\d+|unknown) truncated=(true|false)(?: nextOffset=\d+)?(?: nextByteColumn=\d+)?$/.exec(header);
  if (!match) return;
  let returnedLines = 0;
  while (lines[returnedLines]?.startsWith(`${offset + returnedLines + 1}: `)) returnedLines++;
  if (returnedLines > Number(match[1]) || (!returnedLines && Number(match[1]) > 0)) return;
  return {
    returnedLines,
    partial: match[3] === "true" || match[2] === "unknown" || offset + returnedLines < Number(match[2]) ||
      returnedLines !== Number(match[1]) ||
      lines.some(line => line.endsWith(" [line truncated]")),
  };
}

function observationSource(call: ToolCallItemContent, result: ToolResult, content: string) {
  const raw = result.output.metadata;
  const metadata = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const requested = typeof call.input.path === "string" ? call.input.path : ".";
  const path = !result.failure && typeof metadata.path === "string" ? metadata.path : requested;
  const read = call.toolName === "read_file" && !result.failure;
  const offset = typeof call.input.offset === "number" ? call.input.offset : 0;
  const byteColumn = typeof call.input.byteColumn === "number" ? call.input.byteColumn : 0;
  const window = read ? readWindow(content, path, offset) : undefined;
  // Hosted returnedLines is measured before the output byte cap. Only
  // numbered lines in the matching window prove what reached the worker.
  const skipped = typeof metadata.skipped === "number" && Number.isSafeInteger(metadata.skipped) &&
    metadata.skipped > 0 ? metadata.skipped : undefined;
  const partial = result.output.partial === true || result.output.truncated === true ||
    metadata.truncated === true || metadata.partial === true || metadata.shortenedLine === true ||
    metadata.stdoutTruncated === true || skipped !== undefined || content.endsWith("\n[output truncated]") ||
    (read && (offset > 0 || byteColumn > 0 || !window || window.partial));
  const revision = metadata.contentRevision;
  return {
    tool: call.toolName,
    path, requested,
    ...(read && (window ? { offset, returnedLines: window.returnedLines }
      : { requestedOffset: offset, returnedLines: "unknown" })),
    skipped,
    ...(byteColumn > 0 && { requestedByteColumn: byteColumn }),
    ...(metadata.shortenedLine === true && typeof metadata.nextByteColumn === "number" &&
      Number.isSafeInteger(metadata.nextByteColumn) && metadata.nextByteColumn > 0 &&
      { nextByteColumn: metadata.nextByteColumn }),
    pattern: typeof call.input.pattern === "string" ? call.input.pattern.slice(0, 200) : undefined,
    contentRevision: !result.failure && typeof revision === "string" && revision.trim() && revision.length <= 128
      ? revision : "unknown",
    status: result.failure ? "failed" : partial ? "partial" : "observed",
    failureCode: result.failure?.code,
  };
}

interface PlanObservation {
  index: number;
  path: string;
  named: boolean;
  score: number;
  text: string;
}

function selectPlanEvidence(
  input: Parameters<ProviderPort["generateNext"]>[0],
  calls: ReadonlyMap<string, ToolCallItemContent>,
): string[] {
  const query = input.context.instructions.toLowerCase();
  const scope = input.workspace && new RuntimeWorkspaceScope({
    runId: input.workspace.runId, workspaceId: input.workspace.workspaceId,
    threadId: input.turn.threadId, turnId: input.turn.id, runAttemptId: input.runAttemptId,
    root: input.workspace.filesystemRoot,
  });
  const terms = [...new Set(query.match(/[\p{L}\p{N}_-]{4,}/gu))].slice(0, 64);
  const transitions: PlanObservation[] = [];
  const paths = new Map<string, {
    key: string;
    latest: PlanObservation;
    failure?: PlanObservation;
    partial?: PlanObservation;
  }>();
  for (const [index, result] of input.toolResults.entries()) {
    const call = calls.get(result.toolCallId);
    // Questions and child reports never count as checkout evidence.
    if (!call || !isPlanInspectionTool(call.toolName)) continue;
    const content = result.failure?.message ?? result.output.content;
    if (typeof content !== "string") continue;
    const { path: original, requested, ...source } = observationSource(call, result, content);
    let path = original;
    // Group equivalent attempts without changing the receipt or its disposition.
    if (scope) {
      try {
        const normalized = scope.normalizeToolInput({ path: original }).path;
        if (typeof normalized !== "string") throw new Error("Invalid Plan inspection path");
        path = normalized;
      } catch (error) {
        // Out-of-scope requests keep their literal spelling, separate from workspace paths.
        if (!(error instanceof RuntimeWorkspaceScopeError)) throw error;
      }
    }
    const key = JSON.stringify([source, content]);
    // Collapse unchanged retries, but keep a return to a previous outcome.
    const previous = paths.get(path);
    if (previous?.key === key) continue;
    const receipt = {
      ...source,
      ...(!result.failure && { path: original }),
      ...((result.failure || requested !== original) && { requestedPath: requested }),
      ...(original !== path && { workspaceRelativePath: path }),
    };
    const excerpt = content.slice(0, Math.max(160, 1460 - JSON.stringify(receipt).length - result.toolCallId.length));
    const lower = (path + "\n" + excerpt).toLowerCase();
    const named = path.length > 1 && query.includes(path.toLowerCase());
    const score = (named ? 100 : 0) + terms.filter(term => lower.includes(term)).length;
    const observation = {
      index, score, path, named,
      text: JSON.stringify({
        toolCallId: result.toolCallId, ...receipt,
        excerpt, excerptClipped: content.length > excerpt.length,
      }),
    };
    transitions.push(observation);
    paths.set(path, {
      key, latest: observation,
      failure: result.failure ? observation : previous?.failure,
      partial: source.status === "partial" ? observation : previous?.partial,
    });
  }
  const ranked = [...transitions].sort((a, b) => b.score - a.score || a.index - b.index);
  // Reserve the latest state, best match and last failure for requested paths
  // before filling remaining slots with history and incidental matches.
  const requested = new Set<PlanObservation>();
  const remaining = new Set<PlanObservation>();
  for (const item of ranked) {
    const { latest, failure, partial } = paths.get(item.path)!;
    const group = item.named && !requested.has(latest) ? requested : remaining;
    group.add(latest);
    group.add(item);
    if (failure) group.add(failure);
    if (partial) remaining.add(partial);
  }
  const selected = [...new Set([...requested, ...remaining])].slice(0, 6);
  const evidence = selected.sort((a, b) => a.index - b.index).map(item => item.text);
  if (transitions.length > selected.length)
    evidence.push(`[${transitions.length - selected.length} additional observations omitted]`);
  return evidence;
}
