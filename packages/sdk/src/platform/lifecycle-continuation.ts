import type { LifecycleEvent } from "@repo/platform-protocol";
import {
  createLifecycleOrderingState,
  acceptLifecycleReplayPage,
} from "./lifecycle-ordering.js";
import type {
  FollowLifecycleRequest,
  ReplayLifecycleEventsRequest,
  ReplayLifecycleEventsResponse,
} from "./lifecycle-types.js";
import type { PlatformClientOperationOptions } from "./types.js";
import { PlatformClientOperationError } from "./errors.js";

const DEFAULT_POLL_INTERVAL_MS = 500;
const ACTIVE_POLL_INTERVAL_MS = 150;
const FIRST_POLL_INTERVAL_MS = 75;
const STARTUP_WINDOW_MS = 2_000;

// Only a fresh turn should poll through short gaps in provider startup.
// A reopened chat, tool wait or approval must retain the normal idle backoff.
function startupDeadline(event: LifecycleEvent, deadline: number): number {
  switch (event.type) {
    case "turn.started": {
      const age = Date.now() - Date.parse(event.createdAt);
      return age >= 0 && age < STARTUP_WINDOW_MS
        ? performance.now() + STARTUP_WINDOW_MS - age
        : 0;
    }
    case "assistant_message.delta":
    case "tool_call.started":
    case "approval.requested":
    case "user_input.requested":
      return 0;
    default:
      return deadline;
  }
}
const MIN_POLL_PAUSE_MS = 40;
const MAX_RETRY_DELAY_MS = 2_000;
const NON_RETRYABLE_LIFECYCLE_ERROR_CODES = new Set([
  "ABORTED",
  "INVALID_REQUEST_CONTRACT",
  "INVALID_RESPONSE_CONTRACT",
  "INVALID_RESPONSE_FORMAT",
  "INVALID_ERROR_RESPONSE",
  "MISSING_RUN_ID",
  "unauthorized",
  "forbidden",
  "validation_failed",
  "not_found",
  "conflict",
  "model_unavailable",
  "capability_unsupported",
  "tool_unavailable_in_backend",
  "policy_denied",
  "approval_required",
  "illegal_lifecycle_transition",
  "path_denied",
  "file_not_found",
  "command_failed",
  "command_cancelled",
]);

const TERMINAL_EVENT_TYPES = new Set([
  "turn.completed",
  "turn.failed",
  "turn.interrupted",
]);

function isTerminalLifecycleEventType(type: string): boolean {
  return TERMINAL_EVENT_TYPES.has(type);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timeout = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export function isRetryableLifecycleTransportError(error: unknown): boolean {
  if (
    !(error instanceof PlatformClientOperationError) ||
    !error.retryable ||
    error.statusCode === 401 ||
    error.statusCode === 403 ||
    NON_RETRYABLE_LIFECYCLE_ERROR_CODES.has(error.code)
  ) {
    return false;
  }

  // Unknown server error codes can still represent transient HTTP failures.
  // The transport marks 429/5xx retryable from status, so preserve that signal
  // without treating an unknown code at an ordinary status as transient.
  if (error.code === "UNKNOWN_OPERATION_ERROR") {
    return error.statusCode === 429 || (error.statusCode ?? 0) >= 500;
  }

  return true;
}

export async function replayLifecycleEventsWithRetry(
  input: Pick<LifecycleContinuationInput, "options" | "replay">,
  request: ReplayLifecycleEventsRequest,
): Promise<ReplayLifecycleEventsResponse> {
  let attempt = 0;
  while (true) {
    if (input.options?.signal?.aborted) {
      throw new PlatformClientOperationError(
        "ABORTED",
        "Lifecycle replay was aborted",
        false,
      );
    }
    try {
      return await input.replay(request, input.options);
    } catch (error) {
      if (
        input.options?.signal?.aborted ||
        !isRetryableLifecycleTransportError(error)
      ) {
        throw error;
      }
      attempt += 1;
      input.options?.onLifecycleContinuationStatus?.("reconnecting");
      await delay(
        Math.min(DEFAULT_POLL_INTERVAL_MS * 2 ** attempt, MAX_RETRY_DELAY_MS),
        input.options?.signal,
      );
    }
  }
}

interface LifecycleContinuationInput {
  readonly request: FollowLifecycleRequest;
  readonly options?: PlatformClientOperationOptions;
  replay(
    request: ReplayLifecycleEventsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<ReplayLifecycleEventsResponse>;
}

export async function* followLifecycleEvents(
  input: LifecycleContinuationInput,
): AsyncIterable<LifecycleEvent> {
  const state = createLifecycleOrderingState(
    input.request.turnId,
    input.request.afterSequence ?? null,
    input.options?.expectedLifecycleAttempt,
  );

  const replayStarted = performance.now();
  let startupUntil = 0;
  // Yield directly from the validated page. A second async iterator
  // would add a promise round trip for every saved event on thread open.
  input.options?.onLifecycleContinuationStatus?.("replaying");
  const limit = input.request.replayLimit;
  while (true) {
    let terminal = false;
    const response = await replayLifecycleEventsWithRetry(input, {
      turnId: input.request.turnId,
      afterSequence: state.lastSequence,
      limit,
    });
    const page = acceptLifecycleReplayPage(response, state);
    if (page.recovery) input.options?.onLifecycleRecovery?.(page.recovery);
    for (const event of page.events) {
      startupUntil = startupDeadline(event, startupUntil);
      yield event;
      if (isTerminalLifecycleEventType(event.type)) terminal = true;
    }
    if (terminal) {
      input.options?.onLifecycleContinuationStatus?.("following");
      return;
    }
    if (page.nextSequence === null) break;
  }
  yield* pollLiveEvents(input, state, replayStarted, startupUntil);
}

async function* pollLiveEvents(
  input: LifecycleContinuationInput,
  state: ReturnType<typeof createLifecycleOrderingState>,
  replayStarted: number,
  startupUntil: number,
): AsyncIterable<LifecycleEvent> {
  let attempt = 0;
  input.options?.onLifecycleContinuationStatus?.("following");
  let interval = FIRST_POLL_INTERVAL_MS;
  let started = replayStarted;
  let firstRead = true;
  while (!input.options?.signal?.aborted) {
    // Count successful reads and rendering against the polling interval.
    // Keep reads sequential, and always give a slow server the full retry delay.
    if (interval > 0) {
      const pause = attempt > 0 || interval >= DEFAULT_POLL_INTERVAL_MS ? interval
        : Math.max(firstRead ? 0 : MIN_POLL_PAUSE_MS, interval - (performance.now() - started));
      // A slower history replay already consumed the first poll budget.
      if (pause > 0) await delay(pause, input.options?.signal);
    }
    if (input.options?.signal?.aborted) return;
    try {
      firstRead = false;
      started = performance.now();
      const response = await input.replay(
        {
          turnId: input.request.turnId,
          afterSequence: state.lastSequence,
          limit: input.request.replayLimit,
        },
        input.options,
      );
      const page = acceptLifecycleReplayPage(response, state);
      if (attempt > 0) input.options?.onLifecycleContinuationStatus?.("following");
      attempt = 0;
      if (page.recovery) input.options?.onLifecycleRecovery?.(page.recovery);
      const hasNew = page.events.length > 0;
      for (const event of page.events) {
        startupUntil = startupDeadline(event, startupUntil);
        yield event;
        if (isTerminalLifecycleEventType(event.type)) return;
      }

      // Drain bounded pages immediately. Only an exhausted cursor needs
      // a timer, backing off to the idle cadence when nothing is arriving.
      interval = page.nextSequence !== null ? 0 : hasNew || interval === 0 || performance.now() < startupUntil
        ? ACTIVE_POLL_INTERVAL_MS
        : Math.min(interval * 2, DEFAULT_POLL_INTERVAL_MS);
    } catch (error) {
      if (input.options?.signal?.aborted) return;
      if (isRetryableLifecycleTransportError(error)) {
        attempt += 1;
        input.options?.onLifecycleContinuationStatus?.("reconnecting");
        interval = Math.min(
          DEFAULT_POLL_INTERVAL_MS * Math.pow(2, attempt),
          MAX_RETRY_DELAY_MS,
        );
        continue;
      }
      throw error;
    }
  }
}
