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
  const receipts = events.filter(event =>
    event.type === "turn.blocking_changed" || "requestId" in event ||
    ("itemId" in event && event.itemId && kinds.get(event.itemId) === "user_input_request"),
  );
  const answered: PlanClarification[] = [];
  const requests = new Set<string>();
  const terminal = events.at(-1);
  for (let i = 0; i < receipts.length; i += 6) {
    const [start, request, waiting, resolution, first, last] = receipts.slice(i, i + 6);
    if (start?.type !== "item.started" || start.payload.kind !== "user_input_request" ||
        request?.type !== "user_input.requested" || request.itemId !== start.itemId ||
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
      if (i + 6 !== receipts.length ||
          !((terminal?.type === "turn.failed" && settled.type === "item.failed") ||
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
