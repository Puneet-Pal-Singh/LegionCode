import type { DurableObjectState } from "@cloudflare/workers-types";
import { z } from "zod";
import { CostLedger, type CostEvent } from "@legioncode/execution-engine/runtime";
import {
  NativeReceiptSummarySchema, ReplayLifecycleEventsRequestSchema, ReplayLifecycleEventsResponseSchema,
  runIdFromTurnId, type ReplayLifecycleEventsResponse,
} from "@repo/platform-protocol";
import type { NativeProviderBindingScope } from "@repo/persistence";
import type { Env } from "../types/ai";
import { runEngineJsonResponse } from "./RunEngineHttpResponse";

export const RECEIPT_SELECTION_HEADER = "x-legioncode-receipt-selection";

// Activation-local signals only. A replay must never start or fence provider work.
const drains = new WeakMap<object, Map<string, AbortSignal>>();
function drainKey(scope: Pick<NativeProviderBindingScope, "sessionId" | "threadId" | "turnId" | "runAttemptId">) {
  return JSON.stringify([scope.sessionId, scope.threadId, scope.turnId, scope.runAttemptId]);
}

export function trackProviderDrain(ctx: object, scope: NativeProviderBindingScope, drain: () => Promise<void>) {
  const attempts = drains.get(ctx) ?? new Map<string, AbortSignal>();
  drains.set(ctx, attempts);
  const key = drainKey(scope);
  const done = new AbortController();
  attempts.set(key, done.signal);
  return async () => {
    try {
      await drain();
      done.abort(true);
    } finally {
      if (attempts.get(key) === done.signal) attempts.delete(key);
      if (!done.signal.aborted) done.abort(false);
    }
  };
}

function waitForDrain(done: AbortSignal, cancelled: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      cancelled.removeEventListener("abort", finish);
      done.removeEventListener("abort", finish);
      resolve(done.reason === true && !cancelled.aborted);
    };
    const timer = setTimeout(finish, 3_000);
    done.addEventListener("abort", finish);
    cancelled.addEventListener("abort", finish);
    if (done.aborted || cancelled.aborted) finish();
  });
}

// The existing storage API returns one complete run value. Bound work after that single read.
const MAX_RECEIPT_ROWS = 1_000;
const tokens = z.number().int().safe().nonnegative();
const Measurement = z.object({
  promptTokens: tokens, completionTokens: tokens, totalTokens: tokens,
  cachedInputTokens: tokens.optional(), cacheWriteTokens: tokens.optional(), reasoningTokens: tokens.optional(),
  calculatedCostUsd: z.number().finite().nonnegative(),
  pricingSource: z.enum(["provider", "registry", "litellm", "unknown"]),
}).refine(row => row.promptTokens + row.completionTokens === row.totalTokens &&
  (row.cachedInputTokens ?? 0) + (row.cacheWriteTokens ?? 0) <= row.promptTokens);

function addKnown(sum: number | null, value: number | undefined): number | null {
  return sum === null || value === undefined ? null : sum + value;
}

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
  const unavailable = (nativeReceiptError: NonNullable<ReplayLifecycleEventsResponse["nativeReceiptError"]>) =>
    runEngineJsonResponse(request, env, { ...page, nativeReceiptError });
  const { terminalEventId, ...selection } = receiptSelection;
  if (terminalEventId && last.eventId !== terminalEventId) return unavailable("read_failed");
  const pending = drains.get(ctx)?.get(drainKey({ ...selection, turnId }));
  if (pending) {
    if (!terminalEventId) return runEngineJsonResponse(request, env, { ...page, nativeReceiptsPending: true });
    if (!await waitForDrain(pending, request.signal)) return unavailable("read_failed");
  }
  let events: CostEvent[];
  try {
    events = await new CostLedger(ctx).getEvents(runId);
  } catch {
    return unavailable("read_failed");
  }
  if (!Array.isArray(events)) return unavailable("invalid_measurement");
  if (events.length > MAX_RECEIPT_ROWS) return unavailable("limit_exceeded");

  const seen = new Set<string>();
  let receiptCount = 0, promptTokens = 0, completionTokens = 0;
  let cachedInputTokens: number | null = 0, cacheWriteTokens: number | null = 0;
  let reasoningTokens: number | null = 0, costUsd: number | null = 0;
  for (const event of events) {
    // The gateway treats the first committed row as authoritative, including across index repair.
    if (typeof event?.idempotencyKey !== "string" || !event.idempotencyKey) return unavailable("invalid_measurement");
    if (seen.has(event.idempotencyKey)) continue;
    seen.add(event.idempotencyKey);
    const scope = event.nativeDispatch;
    if (event.runId !== runId || event.sessionId !== receiptSelection.sessionId ||
        scope?.turnId !== turnId || scope.threadId !== receiptSelection.threadId ||
        scope.runAttemptId !== receiptSelection.runAttemptId ||
        event.measurementSource !== "provider" || event.reportedSide !== undefined) continue;
    if (!Number.isSafeInteger(scope.dispatchSequence) || scope.dispatchSequence < 1 ||
        !Number.isSafeInteger(scope.retryCount) || scope.retryCount < 0 ||
        !Measurement.safeParse(event).success) return unavailable("invalid_measurement");

    receiptCount++;
    promptTokens += event.promptTokens;
    completionTokens += event.completionTokens;
    cachedInputTokens = addKnown(cachedInputTokens, event.cachedInputTokens);
    cacheWriteTokens = addKnown(cacheWriteTokens, event.cacheWriteTokens);
    reasoningTokens = addKnown(reasoningTokens, event.reasoningTokens);
    costUsd = event.pricingSource === "unknown" ? null : addKnown(costUsd, event.calculatedCostUsd);
  }
  if (!receiptCount) return runEngineJsonResponse(request, env, page);
  const summary = NativeReceiptSummarySchema.safeParse({
    ...selection, turnId, receiptCount, promptTokens, completionTokens,
    cachedInputTokens, cacheWriteTokens, reasoningTokens, costUsd,
  });
  if (!summary.success) return unavailable("invalid_measurement");
  return runEngineJsonResponse(request, env, { ...page, nativeReceipts: summary.data });
}
