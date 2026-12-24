import {
  ToolCallIdSchema,
  TurnBlockingStateSchema,
  UserIdSchema,
  UserInputRequestSchema,
  UserInputResponseSchema,
  normalizeUserInputResponse,
  type ItemKind,
  type LifecycleEvent,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { PlanClarification } from "../planner/PlanClarifications.js";

const responsePayload = z.object({
  response: UserInputResponseSchema,
  respondedBy: UserIdSchema.nullable(),
}).strict();

const cancellation = z.object({
  status: z.literal("cancelled"),
  reason: z.string(),
}).strict();

function invalid(): Error {
  return new Error("Canonical Plan clarification does not match its settlement.");
}

/** Native questions are serial. Project only their receipts so unrelated
 * usage and thread inputs may interleave without obscuring a missing event. */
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
  const terminal = events.at(-1)?.type;
  let index = 0;
  while (index < receipts.length) {
    const start = receipts[index++];
    const request = receipts[index++];
    const waiting = receipts[index++];
    const resolution = receipts[index++];
    if (start?.type !== "item.started" || start.payload.kind !== "user_input_request" ||
        request?.type !== "user_input.requested" || request.itemId !== start.itemId ||
        waiting?.type !== "turn.blocking_changed") throw invalid();

    const itemId = start.itemId;
    const requestId = ToolCallIdSchema.parse(request.requestId);
    const form = UserInputRequestSchema.parse(request.payload);
    const focus = TurnBlockingStateSchema.parse(waiting.payload.blockingState);
    if (requests.has(requestId) || calls.has(requestId) ||
        focus.kind !== "waiting_for_user_input" || focus.itemId !== itemId || focus.requestId !== requestId ||
        !resolution || !("requestId" in resolution) ||
        resolution.itemId !== itemId || resolution.requestId !== requestId) throw invalid();
    requests.add(requestId);

    // On Stop the coordinator clears focus before settling open items.
    const cancelled = resolution.type === "request.resolved";
    const first = receipts[index++];
    const last = receipts[index++];
    const settled = cancelled ? last : first;
    const cleared = cancelled ? first : last;
    if (!last || last.sequence >= proposalSequence || !settled || !("itemId" in settled) ||
        settled.itemId !== itemId || cleared?.type !== "turn.blocking_changed" ||
        TurnBlockingStateSchema.parse(cleared.payload.blockingState).kind !== "none") throw invalid();
    if (cancelled) {
      if (!cancellation.safeParse(resolution.payload).success || index !== receipts.length ||
          !((terminal === "turn.failed" && settled.type === "item.failed") ||
            (terminal === "turn.interrupted" && settled.type === "item.interrupted"))) throw invalid();
    } else {
      if (resolution.type !== "user_input.responded" || settled.type !== "item.completed" ||
          Object.keys(settled.payload.result).length !== 0) throw invalid();
      const payload = responsePayload.parse(resolution.payload);
      const response = normalizeUserInputResponse(form, payload.response);
      answered.push({ itemId, requestId, form, response });
    }
  }
  return answered;
}
