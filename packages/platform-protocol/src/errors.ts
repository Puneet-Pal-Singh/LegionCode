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
  reason: z.enum(["steering_received", "observation_integrity_lost", "mcp_catalog_unavailable", "mcp_selection_stale", "github_repository_access_required",
    "approval_denied", "approval_timed_out",
    "provider_cooldown", "provider_quota", "provider_connection", "provider_payload_too_large", "provider_context_limit",
    "provider_timeout", "provider_invalid_response", "provider_stream_interrupted", "provider_after_tools"]).optional(),
});

// Never relay arbitrary stderr, host paths or command strings through public
// errors. Only closed classifications and bounded process facts survive replay.
const CommandDetails = z.object({
  reason: z.enum(["github_pr_unconfirmed", "git_commit_indeterminate", "git_review_unavailable", "git_parent_changed", "git_output_too_large", "git_read_failed", "executable_missing",
    "mcp_call_not_started", "mcp_call_unconfirmed",
    "executable_unavailable", "command_setup_failed", "command_cleanup_failed",
    "no_matches", "subprocess_unavailable", "command_exited", "command_signalled",
    "command_deadline"]).optional(),
  exitCode: z.number().int().min(0).max(255).nullable().optional(),
  signal: z.string().regex(/^(?:SIG(?:HUP|INT|QUIT|ILL|TRAP|ABRT|BUS|FPE|KILL|USR1|SEGV|USR2|PIPE|ALRM|TERM|CHLD|CONT|STOP|TSTP|TTIN|TTOU|URG|XCPU|XFSZ|VTALRM|PROF|WINCH|IO|SYS|EMT|INFO)|[1-9]|[1-5]\d|6[0-4])$/).nullable().optional(),
  timedOut: z.boolean().optional(),
  truncated: z.boolean().optional(),
  stdoutBytes: z.number().int().nonnegative().safe().optional(),
  stderrBytes: z.number().int().nonnegative().safe().optional(),
});

function commandFailureMessage(details: NonNullable<ProtocolError["details"]>): string {
  switch (details.reason) {
    case "mcp_call_not_started": return "The MCP call did not start. Check the selected tool and its approval before trying again.";
    case "mcp_call_unconfirmed": return "The MCP call may have taken effect. Check the connected service for the result before trying again. Do not retry automatically.";
    case "git_parent_changed": return "HEAD changed after review. No commit was published. Review the staged changes against the new HEAD before approving again.";
    case "git_review_unavailable": return "Commit review unavailable. Exclude sensitive paths, then verify HEAD, author and fully staged UTF-8 files. Select fewer files if the complete escaped review exceeds 5 MB.";
    case "git_commit_indeterminate": return "Commit unconfirmed. Inspect HEAD and staging before a new review. Do not retry automatically.";
    case "git_output_too_large": return "Git output exceeded the read limit. Request git_diff for a single changed path or read smaller file ranges.";
    case "github_pr_unconfirmed": return "GitHub did not confirm the pull request action. Check repository access, branch rules and the current PR head before retrying.";
    case "git_read_failed": return "Git could not complete this read. Check the workspace and requested path.";
    case "executable_missing": return "Executable not found. Check its absolute path with /usr/bin/which.";
    case "executable_unavailable": return "The selected path is inaccessible or not executable.";
    case "command_setup_failed": return "The command could not start. Verify the working directory and runtime setup.";
    case "command_cleanup_failed": return "The command stopped but its temporary files could not be cleaned up. Check saved changes before continuing.";
    case "no_matches": return "The search returned no matches (exit code 1).";
    case "subprocess_unavailable": return "This executable attempted to launch a subprocess. Use a command backend with process-tree support.";
  }
  if (details.signal) return `The command stopped with signal ${details.signal}.`;
  if (typeof details.exitCode === "number") return `The command exited with status ${details.exitCode}.`;
  return PUBLIC_ERROR_MESSAGES.command_failed;
}

function providerFailureMessage(details: NonNullable<ProtocolError["details"]>): string {
  if (details.providerStatusCode === 401 || details.providerStatusCode === 403)
    return "The provider denied access. Check your provider connection and model permissions before continuing.";
  switch (details.reason) {
    case "provider_cooldown":
      return typeof details.retryAtMs === "number"
        ? `The provider asked us to wait. Review completed work and resume after ${new Date(Math.ceil(details.retryAtMs / 1000) * 1000).toUTCString()}.`
        : "The provider asked us to wait. Review completed work before continuing later.";
    case "provider_quota":
      return "The provider quota is exhausted. Check billing or available credits before continuing.";
    case "provider_connection":
      return "Could not reach the model provider. Check your connection and review saved edits before continuing.";
    case "provider_payload_too_large":
      return "The request exceeds the provider’s size limit. Reduce large attachments or send less data.";
    case "provider_context_limit":
      return "The request exceeds the model’s context window. Shorten the conversation or choose a larger context window.";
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
      if (details.data.reason === "provider_cooldown" && (code === "provider_unavailable" || code === "rate_limited")) {
        const retryAtMs = readErrorData(upstreamDetails, "retryAtMs");
        if (typeof retryAtMs === "number" && Number.isSafeInteger(retryAtMs) && retryAtMs > 0 && retryAtMs <= 8.64e15)
          publicDetails.retryAtMs = retryAtMs;
      }
    }
    if (code === "command_failed" || code === "command_timed_out") {
      const fields = Object.keys(CommandDetails.shape).flatMap((key) => {
        const value = readErrorData(upstreamDetails, key);
        return value === undefined ? [] : [[key, value]];
      });
      const command = CommandDetails.safeParse(Object.fromEntries(fields));
      if (command.success) Object.assign(publicDetails, command.data);
    }
    return {
      code,
      message: code === "command_cancelled" && publicDetails.reason === "steering_received"
        ? "Skipped before execution because the user updated the request."
        : code === "command_failed" ? commandFailureMessage(publicDetails)
        : code === "provider_unavailable" || (code === "rate_limited" && publicDetails.reason === "provider_cooldown")
        ? providerFailureMessage(publicDetails)
        : code === "worker_unavailable" && publicDetails.reason === "mcp_catalog_unavailable"
        ? "Could not load MCP tools. Check the MCP server in Settings and retry in a new turn."
        : code === "policy_denied" ? permissionMessage(publicDetails.reason)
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

export const approvalOutcomes = {
  approval_denied: {
    title: "You declined the request.",
    detail: "The requested action did not run.",
    nextStep: "You can leave it there or ask for a preview without making changes.",
  },
  approval_timed_out: {
    title: "The approval request expired before a decision was recorded.",
    detail: "The requested action did not run.",
    nextStep: "Ask for the action again if you still want to review it.",
  },
} as const;

function permissionMessage(reason: unknown) {
  switch (reason) {
    case "approval_denied":
      // A tool result addresses the model. Keep the actor explicit.
      return "The user declined the request. " + approvalOutcomes.approval_denied.detail;
    case "approval_timed_out": {
      const { title, detail } = approvalOutcomes.approval_timed_out;
      return title + " " + detail;
    }
    case "mcp_selection_stale":
      return "An attached MCP tool changed or access was revoked. Refresh the server and reattach the tool, or remove it before retrying.";
    default:
      return PUBLIC_ERROR_MESSAGES.policy_denied;
  }
}

function readErrorData(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
