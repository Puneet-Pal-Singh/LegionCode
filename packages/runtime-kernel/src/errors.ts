import {
  toPublicProtocolError,
  type ProtocolError,
  type ProtocolErrorCode,
} from "@repo/platform-protocol";

export const RUNTIME_KERNEL_ERROR_CODES = [
  "invalid_turn_identity",
  "workspace_not_found",
  "workspace_not_executable",
  "workspace_prepare_failed",
  "model_final_missing",
  "provider_failed",
  "model_output_limit_exceeded",
  "model_step_limit_exceeded",
  "cost_limit_exceeded",
  "tool_loop_limit_exceeded",
  "worker_failed",
  "tool_not_registered",
  "invalid_tool_input",
  "tool_policy_denied",
  "approval_denied",
  "approval_timed_out",
  "invalid_approval_grant_scope",
  "approval_retry_required",
  "invalid_approval_item",
  "approval_not_active",
  "approval_already_active",
  "approval_resolution_conflict",
  "turn_not_active",
  "turn_already_owned",
  "turn_artifact_settlement_failed",
  "turn_cancelled",
  "context_compaction_unsupported",
] as const;
export type RuntimeKernelErrorCode =
  (typeof RUNTIME_KERNEL_ERROR_CODES)[number];

interface ProviderProgress {
  readonly streamed: boolean;
  readonly toolsRan: boolean;
}

export class RuntimeKernelError extends Error {
  constructor(
    readonly code: RuntimeKernelErrorCode,
    message: string,
    readonly causeError?: unknown,
    readonly providerProgress?: ProviderProgress,
  ) {
    super(message);
    this.name = "RuntimeKernelError";
  }
}

/** A timeout bounds the caller's wait. It does not cancel a store write. */
export async function withAnswerPersistenceDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Answer persistence timed out")), 5_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** A live delivery can be confirmed by replay, never by dispatching it again. */
export class UserInputConfirmationRequired extends Error {
  constructor(readonly confirm: (stillOwned: () => boolean) => Promise<"committed" | "absent">) {
    super("The user input transition could not be confirmed");
  }
}

export class RuntimeLifecycleSettlementError extends Error {
  readonly code = "lifecycle_settlement_failed" as const;

  constructor(
    readonly intendedStatus: "completed" | "interrupted" | "failed",
    readonly causeError: unknown,
  ) {
    super(`Runtime lifecycle settlement failed for ${intendedStatus}`);
    this.name = "RuntimeLifecycleSettlementError";
  }
}

export function toProtocolError(error: unknown): ProtocolError {
  try {
    if (error instanceof RuntimeKernelError) {
      const code = readErrorData(error, "code");
      if (!RUNTIME_KERNEL_ERROR_CODES.some((known) => known === code))
        return toPublicProtocolError(null);
      if (code === "worker_failed") {
        return mapWorkerFailure(readErrorData(error, "causeError"));
      }
      if (code === "provider_failed") {
        return mapProviderFailure(readErrorData(error, "causeError"), readErrorData(error, "providerProgress"));
      }
      return toPublicProtocolError({
        code: mapProtocolErrorCode(code as RuntimeKernelErrorCode),
        details: code === "approval_denied" || code === "approval_timed_out" ? { reason: code } : undefined,
        retryable: isRetryable(code as RuntimeKernelErrorCode),
      });
    }
  } catch {
    // instanceof and descriptor lookup can both fail on a hostile Proxy.
  }
  return toPublicProtocolError(null);
}

function mapProviderFailure(cause: unknown, progress: unknown): ProtocolError {
  const statusCode = readProviderStatusCode(cause);
  const toolsRan = readErrorData(progress, "toolsRan") === true;
  const streamed = readErrorData(progress, "streamed") === true;
  const code = readErrorData(cause, "code");
  const timedOut = statusCode === 408 || code === "TIMEOUT" || readErrorData(cause, "name") === "LLMTimeoutError";
  const reason = code === "PROVIDER_COOLDOWN" ? "provider_cooldown"
    : code === "PROVIDER_QUOTA" || statusCode === 402 ? "provider_quota"
    : code === "PAYLOAD_TOO_LARGE" || statusCode === 413 ? "provider_payload_too_large"
    : code === "context_length_exceeded" ? "provider_context_limit"
    : code === "PROVIDER_OFFLINE" || code === "NETWORK_ERROR" ? "provider_connection"
    : timedOut ? "provider_timeout"
    : code === "INVALID_RESPONSE_CONTRACT" ? "provider_invalid_response"
    : streamed ? "provider_stream_interrupted"
    : toolsRan ? "provider_after_tools" : undefined;
  const transient = statusCode === null || statusCode === 408 || statusCode === 429 || statusCode >= 500;
  return toPublicProtocolError({
    code: statusCode === 429 && reason !== "provider_quota" ? "rate_limited" : "provider_unavailable",
    retryable: !toolsRan && !streamed && transient && readErrorData(cause, "retryable") !== false,
    details: {
      providerStatusCode: statusCode ?? undefined,
      reason,
      retryAtMs: reason === "provider_cooldown" ? readErrorData(cause, "retryAtMs") : undefined,
    },
  });
}

function readProviderStatusCode(error: unknown): number | null {
  try {
    const visited = new Set<unknown>();
    let current = error;
    let depth = 0;
    while (current && depth < 8 && !visited.has(current)) {
      visited.add(current);
      if (typeof current !== "object") break;
      const statusCode = readErrorData(current, "statusCode");
      if (typeof statusCode === "number" && Number.isInteger(statusCode) &&
        statusCode >= 100 && statusCode <= 599) return statusCode;
      current = readErrorData(current, "causeError") ?? readErrorData(current, "cause") ??
        readErrorData(current, "lastError") ?? readErrorData(current, "error");
      depth += 1;
    }
  } catch {
    // No diagnostic from an accessor or Proxy is public status evidence.
  }
  return null;
}

function readErrorData(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function mapWorkerFailure(cause: unknown): ProtocolError {
  return toPublicProtocolError(cause, {
    code: "command_failed",
    retryable: true,
  });
}

function mapProtocolErrorCode(code: RuntimeKernelErrorCode): ProtocolErrorCode {
  switch (code) {
    case "workspace_not_found":
      return "not_found";
    case "workspace_prepare_failed":
      return code;
    case "workspace_not_executable":
    case "invalid_turn_identity":
      return "conflict";
    case "worker_failed":
      return "command_failed";
    case "provider_failed":
      return "provider_unavailable";
    case "tool_not_registered":
      return "not_found";
    case "invalid_tool_input":
    case "model_final_missing":
      return "validation_failed";
    case "tool_policy_denied":
    case "approval_denied":
    case "approval_timed_out":
      return "policy_denied";
    case "approval_retry_required":
      return "approval_required";
    case "invalid_approval_item":
    case "invalid_approval_grant_scope":
    case "approval_not_active":
    case "approval_already_active":
    case "approval_resolution_conflict":
    case "turn_not_active":
    case "turn_already_owned":
      return "conflict";
    case "model_output_limit_exceeded":
    case "model_step_limit_exceeded":
    case "cost_limit_exceeded":
    case "tool_loop_limit_exceeded":
      return code;
    case "turn_artifact_settlement_failed":
    case "context_compaction_unsupported":
      return "internal_error";
    case "turn_cancelled":
      return "conflict";
  }
}

function isRetryable(code: RuntimeKernelErrorCode): boolean {
  return (
    code === "worker_failed" ||
    code === "provider_failed" ||
    code === "approval_retry_required"
  );
}
