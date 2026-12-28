import type { DurableObjectState } from "@cloudflare/workers-types";
import { CostLedger } from "@legioncode/execution-engine/runtime";
import {
  NativeReceiptSummarySchema, ReplayLifecycleEventsRequestSchema, ReplayLifecycleEventsResponseSchema,
  runIdFromTurnId,
} from "@repo/platform-protocol";
import type { Env } from "../types/ai";
import { runEngineJsonResponse } from "./RunEngineHttpResponse";

export const RECEIPT_SELECTION_HEADER = "x-legioncode-receipt-selection";

/** Only the existing hosted replay request supplies this internal, admission-checked selection. */
export async function projectNativeReceipts(
  request: Request, env: Env, ctx: DurableObjectState, response: Response,
): Promise<Response> {
  const header = request.headers.get(RECEIPT_SELECTION_HEADER);
  if (!response.ok || header === null) return response;

  const { turnId, receiptSelection } = ReplayLifecycleEventsRequestSchema.parse(JSON.parse(header));
  const page = ReplayLifecycleEventsResponseSchema.parse(await response.json());
  // A full page can end in a terminal event and still carry a cursor.
  const last = page.events.at(-1);
  if (!receiptSelection || !last ||
      (last.type !== "turn.interrupted" && last.type !== "turn.completed" && last.type !== "turn.failed") ||
      page.events.some(event => event.turnId !== turnId || event.threadId !== receiptSelection.threadId ||
        event.runAttemptId !== receiptSelection.runAttemptId)) {
    return runEngineJsonResponse(request, env, page);
  }

  const runId = runIdFromTurnId(turnId);
  const events = await new CostLedger(ctx).getEvents(runId);
  const seen = new Set<string>();
  const measured = events.filter(event => {
    // Match the gateway's first committed receipt, including across index repair.
    if (typeof event.idempotencyKey !== "string" || !event.idempotencyKey || seen.has(event.idempotencyKey)) return false;
    seen.add(event.idempotencyKey);
    const scope = event.nativeDispatch;
    return event.runId === runId && event.sessionId === receiptSelection.sessionId &&
      scope?.turnId === turnId && scope.threadId === receiptSelection.threadId &&
      scope.runAttemptId === receiptSelection.runAttemptId &&
      Number.isSafeInteger(scope.dispatchSequence) && scope.dispatchSequence > 0 &&
      Number.isSafeInteger(scope.retryCount) && scope.retryCount >= 0 &&
      event.measurementSource === "provider" && event.reportedSide === undefined;
  });
  if (!measured.length) return runEngineJsonResponse(request, env, page);

  const breakdown = (key: "cachedInputTokens" | "cacheWriteTokens" | "reasoningTokens") =>
    measured.reduce<number | null>((sum, row) =>
      sum === null || row[key] === undefined ? null : sum + row[key], 0);
  const nativeReceipts = NativeReceiptSummarySchema.parse({
    ...receiptSelection, turnId, receiptCount: measured.length,
    promptTokens: measured.reduce((sum, row) => sum + row.promptTokens, 0),
    completionTokens: measured.reduce((sum, row) => sum + row.completionTokens, 0),
    cachedInputTokens: breakdown("cachedInputTokens"),
    cacheWriteTokens: breakdown("cacheWriteTokens"),
    reasoningTokens: breakdown("reasoningTokens"),
    costUsd: measured.some(row => !["provider", "registry", "litellm"].includes(row.pricingSource))
      ? null : measured.reduce((sum, row) => sum + row.calculatedCostUsd, 0),
  });
  return runEngineJsonResponse(request, env, { ...page, nativeReceipts });
}
