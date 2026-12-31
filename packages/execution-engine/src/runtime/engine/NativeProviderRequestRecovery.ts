import { LLMTimeoutError } from "../llm/LLMGateway.js";
import { ProviderGenerationError } from "../provider/adapters/ProviderGenerationError.js";
import { ProviderError, UnconfirmedWorkerTransportError } from "../provider/base/ProviderAdapter.js";
import { classifyProviderRejection, providerRetryDelay } from "../provider/ProviderRequestPolicy.js";

const DEFAULT_RATE_LIMIT_DELAY_MS = 60_000;
const DEFAULT_TRANSIENT_DELAY_MS = 1_000;
const MAX_AUTOMATIC_WAIT_MS = 60_000;
const MAX_JITTER_MS = 250;

export interface ProviderRequestRecoveryResult<T> {
  readonly value: T;
  readonly retryCount: number;
}

export type ProviderRecoveryReason = "rate_limit" | "transient";

export async function runWithProviderRequestRecovery<T>(
  operation: (retryCount: number) => Promise<T>,
  options: {
    signal?: AbortSignal;
    maxRetries?: number;
    sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
    onRetry?: (
      delayMs: number,
      retryCount: number,
      reason: ProviderRecoveryReason,
    ) => Promise<void> | void;
  } = {},
): Promise<ProviderRequestRecoveryResult<T>> {
  const maxRetries = options.maxRetries ?? 1;
  const sleep = options.sleep ?? waitForRetryWindow;
  let retryCount = 0;

  while (true) {
    options.signal?.throwIfAborted();
    try {
      return { value: await operation(retryCount), retryCount };
    } catch (error) {
      options.signal?.throwIfAborted();
      const failure = diagnoseProviderFailure(error);
      if (failure.rejection) {
        throw new ProviderError("native", "Provider rejected the request", undefined, {
          statusCode: failure.status,
          retryable: false,
          code: failure.rejection,
        });
      }
      if (!failure.retryable) throw error;
      const minimum = failure.minimum;
      if (minimum > MAX_AUTOMATIC_WAIT_MS ||
          (retryCount >= maxRetries && failure.hinted)) {
        // Never shorten Retry-After to fit the automatic wait budget.
        throw new SanitizedRequestFailure(canDrainOnProviderLoss(error), "native", "Provider requested a longer cooldown", undefined, {
          statusCode: failure.status,
          code: "PROVIDER_COOLDOWN",
          retryable: false,
          retryAtMs: Date.now() + minimum,
        });
      }
      if (retryCount >= maxRetries) {
        if (failure.network) {
          throw new SanitizedRequestFailure(canDrainOnProviderLoss(error), "native", "Provider connection failed", undefined, {
            code: "NETWORK_ERROR",
            retryable: true,
          });
        }
        throw error;
      }
      retryCount += 1;
      const jitter = Math.floor(Math.random() * (MAX_JITTER_MS + 1));
      const delayMs = Math.min(MAX_AUTOMATIC_WAIT_MS, minimum + jitter);
      await options.onRetry?.(delayMs, retryCount, failure.rateLimited ? "rate_limit" : "transient");
      await sleep(delayMs, options.signal);
    }
  }
}

class SanitizedRequestFailure extends ProviderError {
  constructor(readonly fromTransport: boolean, ...args: ConstructorParameters<typeof ProviderError>) {
    super(...args);
  }
}

/** Keep admitted children running only for a transport failure. A cooldown
 * forbids replaying this request but does not revoke another job's lease. */
export function canDrainOnProviderLoss(error: unknown): boolean {
  // Never infer permission to keep running from an error string, a retryable
  // database exception, or a timeout during cost settlement.
  if (error instanceof SanitizedRequestFailure) return error.fromTransport;
  return error instanceof UnconfirmedWorkerTransportError ||
    error instanceof LLMTimeoutError ||
    ((error instanceof ProviderError || error instanceof ProviderGenerationError) &&
      diagnoseProviderFailure(error).retryable);
}

/** Interpret HTTP, adapter and SDK evidence once. Do not carry vendor
 * messages, raw request bodies or credentials into public diagnostics. */
function diagnoseProviderFailure(error: unknown) {
  const chain = errorChain(error);
  let status: number | undefined;
  let explicit: boolean | undefined;
  let hint: number | undefined;
  const clues: string[] = [];
  for (const candidate of chain) {
    if (typeof candidate === "string") clues.push(candidate);
    if (!candidate || typeof candidate !== "object") continue;
    const detail = candidate as Record<string, unknown>;
    const http = detail.statusCode ?? detail.status;
    if (typeof http === "number" && Number.isInteger(http) && http >= 100 && http <= 599) status ??= http;
    const retryable = detail.retryable ?? detail.isRetryable;
    if (typeof retryable === "boolean") explicit ??= retryable;
    const message = typeof detail.message === "string" ? detail.message : "";
    clues.push(message);
    if (typeof detail.code === "string") clues.push(detail.code);
    const delay = readRetryDelay(detail, message);
    if (delay != null) hint = Math.max(hint ?? 0, delay);
  }
  const evidence = clues.join(" ");
  const rejection = error instanceof ProviderError &&
    (error.code === "PROVIDER_QUOTA" || error.code === "PROVIDER_OFFLINE")
    ? error.code : classifyProviderRejection(status ?? null, evidence);
  const rateLimited = status === 429 || /\b(?:rate limit|quota exceeded|resource_exhausted|too many requests|status(?: code)?[=: ]+429)\b/iu.test(evidence);
  const network = status === undefined && /\b(?:failed to fetch|fetch failed|network[ _]error|network request failed|connection reset|socket hang up|ECONNRESET|ENOTFOUND)\b/iu.test(evidence);
  const transient = status === 408 || rateLimited || (status !== undefined && status >= 500) ||
    network || /\btimed out\b/iu.test(evidence);
  const permanent = status != null && status >= 400 && status < 500 && status !== 408 && status !== 429;
  return {
    status,
    rejection,
    rateLimited,
    network,
    retryable: !rejection && !permanent && (explicit ?? transient),
    hinted: hint != null,
    minimum: hint == null ? (rateLimited ? DEFAULT_RATE_LIMIT_DELAY_MS : DEFAULT_TRANSIENT_DELAY_MS)
      : Math.max(DEFAULT_TRANSIENT_DELAY_MS, Math.ceil(hint)),
  } as const;
}

function readRetryDelay(detail: Record<string, unknown>, message: string) {
  if (typeof detail.retryAtMs === "number" && detail.retryAtMs > 0) {
    return Math.max(0, detail.retryAtMs - Date.now());
  }
  const headers = detail.responseHeaders ?? detail.headers;
  let header: unknown;
  if (headers instanceof Headers) {
    header = headers.get("retry-after");
  } else if (headers && typeof headers === "object") {
    const values = headers as Record<string, unknown>;
    header = values["retry-after"] ?? values["Retry-After"];
  }
  return providerRetryDelay(header ?? detail.retryAfter ?? detail.retryAfterSeconds, message);
}

function errorChain(error: unknown): unknown[] {
  const values: unknown[] = [];
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current && values.length < 8 && !visited.has(current)) {
    visited.add(current);
    values.push(current);
    if (typeof current !== "object") break;
    const record = current as Record<string, unknown>;
    current =
      record.causeError ?? record.cause ?? record.lastError ?? record.error ?? record.data;
  }
  return values;
}

function waitForRetryWindow(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      cleanup();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
