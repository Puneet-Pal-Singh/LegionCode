import {
  ToolCallIdSchema, TurnBlockingStateSchema, UserIdSchema,
  UserInputRequestSchema, UserInputResponseSchema, normalizeUserInputResponse,
  type ItemKind, type LifecycleEvent,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { PlanClarification } from "../planner/PlanClarifications.js";

const responsePayload = z.object({
  response: UserInputResponseSchema,
  respondedBy: UserIdSchema.nullable(),
}).strict();
const cancellation = z.object({
  status: z.literal("cancelled"),
  reason: z.string().min(1),
}).strict();
const blocking = z.object({ blockingState: TurnBlockingStateSchema }).strict();

function invalid(): Error {
  return new Error("Plan clarification does not match its lifecycle settlement.");
}

// Questions block the native loop. Usage and accepted thread inputs can
// arrive during the wait without advancing the question state.
export function readPlanQuestions(
  events: readonly LifecycleEvent[],
  kinds: ReadonlyMap<string, ItemKind>,
  calls: ReadonlyMap<string, unknown>,
  proposalSequence: number,
): PlanClarification[] {
  const answered: PlanClarification[] = [];
  const requests = new Set<string>();
  const terminal = events.at(-1);
  const inspecting = new Set<string>();
  let cancelledRequest = false;
  let cursor = 0;

  // Read through the original stream. A manual compaction can run while
  // waiting, but no model step can apply steering or dispatch another tool.
  function nextReceipt(): LifecycleEvent | undefined {
    while (cursor < events.length) {
      const event = events[cursor++]!;
      if (event.type === "usage.updated" || event.type === "turn.input.accepted" ||
          event.type === "context_budget.updated") continue;
      if ("itemId" in event && event.itemId && kinds.get(event.itemId) === "context_compaction" &&
          (event.type.startsWith("context_compaction.") || event.type.startsWith("item."))) continue;
      return event;
    }
  }

  while (cursor < events.length) {
    const start = events[cursor++]!;
    if (start.type === "turn.blocking_changed" || "requestId" in start) throw invalid();
    // Application acknowledges a model step. Neither cancellation nor a
    // reserved final proposal permits the inspection loop to resume.
    if (start.type === "turn.input.applied" &&
        (cancelledRequest || start.sequence >= proposalSequence)) throw invalid();
    if (!("itemId" in start) || !start.itemId) continue;
    const kind = kinds.get(start.itemId);
    if (cancelledRequest && kind !== "context_compaction") throw invalid();
    if (kind === "tool_call") {
      if (start.type === "item.started") inspecting.add(start.itemId);
      else if (start.type.startsWith("item.")) inspecting.delete(start.itemId);
    }
    if (kind !== "user_input_request") continue;
    if (start.type !== "item.started" || inspecting.size) throw invalid();

    const request = nextReceipt();
    const waiting = nextReceipt();
    const resolution = nextReceipt();
    const first = nextReceipt();
    const last = nextReceipt();
    if (request?.type !== "user_input.requested" || request.itemId !== start.itemId ||
        waiting?.type !== "turn.blocking_changed" || waiting.itemId !== undefined ||
        !resolution || !("requestId" in resolution) || resolution.itemId !== start.itemId ||
        resolution.requestId !== request.requestId || !first || !last ||
        last.sequence >= proposalSequence) throw invalid();

    const itemId = start.itemId;
    const requestId = ToolCallIdSchema.parse(request.requestId);
    const form = UserInputRequestSchema.parse(request.payload);
    const focus = blocking.parse(waiting.payload).blockingState;
    if (requests.has(requestId) || calls.has(requestId) ||
        focus.kind !== "waiting_for_user_input" || focus.itemId !== itemId ||
        focus.requestId !== requestId) throw invalid();
    requests.add(requestId);

    // Stop clears focus before settling open work. A response completes
    // the item before releasing focus to the next model step.
    const cancelled = resolution.type === "request.resolved";
    const settled = cancelled ? last : first;
    const cleared = cancelled ? first : last;
    if (!("itemId" in settled) || settled.itemId !== itemId ||
        cleared.type !== "turn.blocking_changed" || cleared.itemId !== undefined ||
        blocking.parse(cleared.payload).blockingState.kind !== "none") throw invalid();
    if (cancelled) {
      const { reason } = cancellation.parse(resolution.payload);
      cancelledRequest = true;
      if (!((terminal?.type === "turn.failed" && settled.type === "item.failed") ||
            (terminal?.type === "turn.interrupted" && settled.type === "item.interrupted" &&
              settled.payload.reason === reason && terminal.payload.outcome.reason === reason))) throw invalid();
      continue;
    }
    if (resolution.type !== "user_input.responded" || settled.type !== "item.completed" ||
        Object.keys(settled.payload.result).length) throw invalid();
    const payload = responsePayload.parse(resolution.payload);
    const response = normalizeUserInputResponse(form, payload.response);
    answered.push({ itemId, requestId, form, response });
  }
  return answered;
}
