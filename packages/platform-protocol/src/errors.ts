import { z } from "zod";
import { JsonRecordSchema } from "./common.js";

export const ProtocolErrorCodeSchema = z.enum([
  "validation_failed",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "provider_unavailable",
  "model_unavailable",
  "worker_unavailable",
  "workspace_prepare_failed",
  "command_failed",
  "command_timed_out",
  "command_cancelled",
  "file_not_found",
  "path_denied",
  "artifact_upload_failed",
  "git_command_failed",
  "capability_unsupported",
  "tool_unavailable_in_backend",
  "policy_denied",
  "approval_required",
  "illegal_lifecycle_transition",
  "model_output_limit_exceeded",
  "model_step_limit_exceeded",
  "tool_loop_limit_exceeded",
  "cost_limit_exceeded",
  "internal_error",
]);
export type ProtocolErrorCode = z.infer<typeof ProtocolErrorCodeSchema>;

export function isExecutionLimitCode(code: string): code is
  | "model_output_limit_exceeded"
  | "model_step_limit_exceeded"
  | "tool_loop_limit_exceeded"
  | "cost_limit_exceeded" {
  return code === "model_output_limit_exceeded" || code === "model_step_limit_exceeded" ||
    code === "tool_loop_limit_exceeded" || code === "cost_limit_exceeded";
}

export const ProtocolErrorSchema = z
  .object({
    code: ProtocolErrorCodeSchema,
    message: z.string().min(1).max(10_000),
    retryable: z.boolean(),
    correlationId: z.string().min(1).max(200).nullable(),
    details: JsonRecordSchema.nullable(),
  })
  .strict();
export type ProtocolError = z.infer<typeof ProtocolErrorSchema>;

const PUBLIC_ERROR_MESSAGES = {
  validation_failed: "The request could not be validated.",
  unauthorized: "Authentication is required.",
  forbidden: "This operation is not permitted.",
  not_found: "The requested resource was not found.",
  conflict: "The request conflicts with the current state.",
  rate_limited: "The request is temporarily rate limited. Try again later.",
  provider_unavailable: "The model provider request failed.",
  model_unavailable: "The selected model is unavailable.",
  worker_unavailable: "The execution environment is unavailable.",
  workspace_prepare_failed: "The workspace could not be prepared.",
  command_failed: "The operation failed.",
  command_timed_out: "The operation timed out.",
  command_cancelled: "The operation was cancelled.",
  file_not_found: "The requested file was not found.",
  path_denied: "The requested path is not permitted.",
  artifact_upload_failed: "The artifact could not be saved.",
  git_command_failed: "The Git operation failed.",
  capability_unsupported: "This capability is unavailable.",
  tool_unavailable_in_backend: "This tool is unavailable in the selected environment.",
  policy_denied: "The operation was denied by policy. Do not repeat it or bypass the permission policy. Continue with permitted work.",
  approval_required: "Approval is required for this operation.",
  illegal_lifecycle_transition: "The operation conflicts with the current lifecycle state.",
  model_output_limit_exceeded: "The model reached its output limit. Review completed work before requesting the remaining output.",
  model_step_limit_exceeded: "The model step limit was reached. Review completed work and continue only the remaining steps.",
  tool_loop_limit_exceeded: "The tool call limit was reached. Review completed work and continue only the remaining steps.",
  cost_limit_exceeded: "The cost limit was reached. Check the budget and review completed work before continuing.",
  internal_error: "The request could not be completed.",
} satisfies Record<ProtocolErrorCode, string>;

const PublicClassificationSchema = z.object({
  code: ProtocolErrorCodeSchema,
  retryable: z.boolean().optional(),
});
const PublicErrorDetailsSchema = z.object({
  providerStatusCode: z.number().int().min(100).max(599).optional(),
  reason: z.enum(["observation_integrity_lost", "mcp_catalog_unavailable", "mcp_selection_stale", "github_repository_access_required",
    "provider_timeout", "provider_invalid_response", "provider_stream_interrupted", "provider_after_tools"]).optional(),
});

function providerFailureMessage(details: NonNullable<ProtocolError["details"]>): string {
  if (details.providerStatusCode === 401 || details.providerStatusCode === 403)
    return "The provider denied access. Check the Cloud connection and model permissions before continuing.";
  switch (details.reason) {
    case "provider_timeout":
      return "The model request timed out. Review any saved edits before continuing.";
    case "provider_invalid_response":
      return "The model returned an invalid response. Check saved edits before requesting the remaining work.";
    case "provider_stream_interrupted":
      return "The model response stopped before completion. Check saved edits before continuing.";
    case "provider_after_tools":
      return "The model request failed after tool activity. Review completed steps before continuing.";
    default:
      return PUBLIC_ERROR_MESSAGES.provider_unavailable;
  }
}

/** Public error text is a contract, never a redacted upstream diagnostic.
 * The caller may supply its own correlation ID; an upstream ID is never adopted.
 * Neither validation as ProtocolError nor an Error subclass makes prose safe.
 */
export function toPublicProtocolError(
  input: unknown,
  fallback: Pick<ProtocolError, "code" | "retryable"> = {
    code: "internal_error",
    retryable: false,
  },
  trustedCorrelationId: string | null = null,
): ProtocolError {
  try {
    // Inspect data properties only. SDK objects can contain accessors; even
    // descriptor lookup can throw for a Proxy, so reflection stays in this guard.
    const classification = PublicClassificationSchema.safeParse({
      code: readErrorData(input, "code"),
      retryable: readErrorData(input, "retryable"),
    });
    const code = classification.success ? classification.data.code : fallback.code;
    const retryable = isExecutionLimitCode(code) ? false : classification.success
      ? classification.data.retryable ?? fallback.retryable
      : fallback.retryable;
    const upstreamDetails = readErrorData(input, "details");
    const details = PublicErrorDetailsSchema.safeParse({
      providerStatusCode: readErrorData(upstreamDetails, "providerStatusCode"),
      reason: readErrorData(upstreamDetails, "reason"),
    });
    const publicDetails: NonNullable<ProtocolError["details"]> = {};
    if (details.success) {
      if (details.data.providerStatusCode !== undefined)
        publicDetails.providerStatusCode = details.data.providerStatusCode;
      if (details.data.reason !== undefined)
        publicDetails.reason = details.data.reason;
    }
    return {
      code,
      message: code === "provider_unavailable" ? providerFailureMessage(publicDetails)
        : code === "worker_unavailable" && publicDetails.reason === "mcp_catalog_unavailable"
        ? "Could not load MCP tools. Check the MCP server in Settings and retry in a new turn."
        : code === "policy_denied" && publicDetails.reason === "mcp_selection_stale"
          ? "An attached MCP tool changed or access was revoked. Refresh the server and reattach the tool, or remove it before retrying."
          : code === "workspace_prepare_failed" && publicDetails.reason === "github_repository_access_required"
            ? "Reconnect GitHub repository access in Settings → Git & worktrees, then retry this task."
            : PUBLIC_ERROR_MESSAGES[code],
      retryable,
      correlationId: trustedCorrelationId,
      details: Object.keys(publicDetails).length > 0 ? publicDetails : null,
    };
  } catch {
    // Never inspect, stringify or log a value thrown by upstream reflection.
    return {
      code: fallback.code,
      message: PUBLIC_ERROR_MESSAGES[fallback.code],
      retryable: fallback.retryable,
      correlationId: trustedCorrelationId,
      details: null,
    };
  }
}

function readErrorData(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
