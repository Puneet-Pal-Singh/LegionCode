import {
  LifecycleEventSchema, RunSchema, TurnSchema, publicUserInputResponse,
  type ItemKind, type LifecycleEvent, type Run as ProtocolRun, type RunAttemptId, type Turn,
} from "@repo/platform-protocol";
import { isPlanInspectionTool } from "@repo/runtime-kernel/ports";
import type { RuntimeLifecycleEventStore } from "@repo/runtime-kernel";
import { readPlanQuestions } from "./CanonicalPlanQuestions.js";
import type { PlanClarification } from "../planner/PlanClarifications.js";
import type { Plan } from "../planner/index.js";
import { PlanProposalSchema } from "../planner/PlanProposal.js";
import { Run } from "../run/index.js";
import { buildPlanModeResponse, persistPlanArtifact } from "./RunPlanModePolicy.js";

/** An immutable snapshot of the structured planner result, never request metadata. */
export interface CapturedPlanCompletion {
  readonly clarifications: string;
  readonly plan: string;
  readonly artifact: string;
  readonly output: string;
}

export interface CanonicalPlanCompletion {
  readonly lifecycleEvents: RuntimeLifecycleEventStore;
  readonly run: ProtocolRun;
  readonly turn: Turn;
  readonly runAttemptId: RunAttemptId;
  readonly captured: CapturedPlanCompletion | null;
}

export async function capturePlanCompletion(
  run: Run, value: Plan, clarifications: readonly PlanClarification[],
): Promise<CapturedPlanCompletion> {
  // The planner already received the live observations. Capture only what
  // the canonical question stream can prove, in the original question order.
  const receipts = await Promise.all(clarifications.map(async ({ itemId, requestId, form, response }) => ({
    itemId, requestId, form, response: await publicUserInputResponse(form, response),
  })));
  const plan = PlanProposalSchema.parse(value);
  const artifact = persistPlanArtifact(run, plan);
  return Object.freeze({
    clarifications: JSON.stringify(receipts),
    plan: JSON.stringify(plan), artifact: JSON.stringify(artifact), output: buildPlanModeResponse(artifact),
  });
}

/** Read the real kernel terminal and final item before projecting legacy run state. */
export async function readCanonicalPlanTerminal(run: Run, input: CanonicalPlanCompletion): Promise<{
  readonly terminal: Extract<LifecycleEvent, { type: "turn.completed" | "turn.failed" | "turn.interrupted" }>;
  readonly output: string;
}> {
  const protocolRun = RunSchema.parse(input.run);
  const turn = TurnSchema.parse(input.turn);
  if (run.metadata.manifest?.mode !== "plan" || protocolRun.mode !== "plan" ||
    protocolRun.executionCapability !== "repository" || protocolRun.id !== run.id || turn.runId !== run.id ||
    turn.threadId !== protocolRun.threadId) throw invalid();

  const events: LifecycleEvent[] = [];
  const calls = new Map<string, { itemId: string; name: string }>();
  const inspectionItems = new Set<string>();
  const itemId = `itm_${turn.id.slice(4)}_plan`;
  const kinds = new Map<string, ItemKind>();
  const settled = new Set<string>();
  let afterSequence = 0;
  while (true) {
    const page = await input.lifecycleEvents.replay({ turnId: turn.id, afterSequence, limit: 100 });
    if (page.events.length > 100 || events.length + page.events.length > 512) throw invalid();
    for (const value of page.events) {
      const event = LifecycleEventSchema.parse(value);
      if (event.turnId !== turn.id || event.threadId !== protocolRun.threadId ||
        event.runAttemptId !== input.runAttemptId || event.sequence !== events.length + 1 ||
        event.producer.kind !== "runtime_kernel" || event.producer.id !== "runtime-kernel-native") throw invalid();
      if (event.type === "item.started") {
        const kind = event.payload.kind;
        if (!kind || kinds.has(event.itemId) ||
            (event.itemId === itemId ? kind !== "assistant_message" :
              kind !== "tool_call" && kind !== "context_compaction" && kind !== "user_input_request")) throw invalid();
        kinds.set(event.itemId, kind);
      }
      if (event.type === "item.completed" || event.type === "item.failed" ||
          event.type === "item.interrupted" || event.type === "item.declined") {
        if (!kinds.has(event.itemId) || settled.has(event.itemId)) throw invalid();
        settled.add(event.itemId);
      }
      if (event.type === "tool_call.started") {
        const name = event.payload.toolName;
        if (!name || !isPlanInspectionTool(name) || kinds.get(event.itemId) !== "tool_call" ||
          calls.has(event.toolCallId) || inspectionItems.has(event.itemId)) throw invalid();
        calls.set(event.toolCallId, { itemId: event.itemId, name });
        inspectionItems.add(event.itemId);
      } else if ("toolCallId" in event && event.type.startsWith("tool_call.")) {
        const call = calls.get(event.toolCallId);
        if (!call || call.itemId !== event.itemId ||
          ("toolName" in event.payload && event.payload.toolName && event.payload.toolName !== call.name)) throw invalid();
      }
      if (event.type.startsWith("approval.") || event.type.startsWith("artifact.") ||
          event.type.startsWith("hook.") || event.type.startsWith("workspace.") ||
          event.type === "turn.diff_updated" || event.type === "file_change.patch_updated" ||
          event.type === "command_execution.output_delta" || event.type === "plan.updated") throw invalid();
      events.push(event);
    }
    if (page.nextSequence === null) break;
    if (page.events.length === 0 || page.nextSequence !== events.at(-1)?.sequence) throw invalid();
    afterSequence = page.nextSequence;
  }
  const terminals = events.filter((event): event is Extract<LifecycleEvent, {
    type: "turn.completed" | "turn.failed" | "turn.interrupted";
  }> => event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted");
  const terminal = terminals[0];
  if (!terminal || terminals.length !== 1 || terminal !== events.at(-1) ||
    events[0]?.type !== "turn.queued" || events[1]?.type !== "turn.started" || events[2]?.type !== "run_attempt.started") throw invalid();

  const started = events.find(event => event.type === "item.started" && event.itemId === itemId);
  const answered = readPlanQuestions(events, kinds, calls, started?.sequence ?? Infinity);
  const deltas = events.filter((event) => event.type === "assistant_message.delta");
  if (deltas.some((event) => event.type !== "assistant_message.delta" || event.itemId !== itemId ||
    event.payload.phase !== "final_answer")) throw invalid();
  const output = deltas.flatMap((event) => event.type === "assistant_message.delta" ? [event.payload.delta] : []).join("");
  if (terminal.type === "turn.completed") {
    const captured = input.captured;
    if (!captured || JSON.stringify(answered) !== captured.clarifications) throw invalid();
    const plan = PlanProposalSchema.parse(JSON.parse(captured.plan));
    const artifact = run.metadata.planArtifact;
    if (!artifact || JSON.stringify(artifact) !== captured.artifact || !Number.isFinite(Date.parse(artifact.createdAt))) throw invalid();
    // Reuse the plan/artifact owner to verify all task and handoff fields.
    const copy = Run.fromJSON({ ...run.toJSON(), metadata: { ...run.metadata } });
    const expected = persistPlanArtifact(copy, plan);
    expected.createdAt = artifact.createdAt;
    if (JSON.stringify(expected) !== captured.artifact || buildPlanModeResponse(artifact) !== captured.output || output !== captured.output) throw invalid();
    if (kinds.size !== settled.size) throw invalid();
    for (const [id, kind] of kinds) {
      if (kind === "tool_call" && !inspectionItems.has(id)) throw invalid();
    }
    const completed = events.find(event => event.type === "item.completed" && event.itemId === itemId);
    if (!started || completed?.type !== "item.completed" || completed.payload.result.output !== output ||
        events.at(-2)?.type !== "run_attempt.succeeded") throw invalid();
    if (deltas.some(event => event.sequence <= started.sequence || event.sequence >= completed.sequence)) throw invalid();
  } else if (output && (!input.captured || !input.captured.output.startsWith(output))) {
    throw invalid();
  }
  return { terminal, output };
}

function invalid(): Error {
  return new Error("Canonical structured plan completion evidence is unavailable or mismatched.");
}
