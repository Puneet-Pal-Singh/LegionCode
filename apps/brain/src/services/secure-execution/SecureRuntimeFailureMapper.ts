import type { JsonRecord, ProtocolError } from "@repo/platform-protocol";
import { z } from "zod";
import type {
  SecureExecutionFailureContext,
  SecureExecutionOutcome,
} from "./SecureExecutionContract";

const CommandExit = z.object({
  exitCode: z.number().int().min(1).max(255).refine(code => code !== 137),
}).strict();

const EmptyCommandRejection = z.object({
  kind: z.literal("pre_execution_rejection"),
  executionStarted: z.literal(false),
  ruleId: z.literal("bash.empty_command"),
  reason: z.string().min(1).max(512),
  correctionGuidance: z.string().min(1).max(512),
}).strict();

export class SecureRuntimeFailureMapper {
  toRuntimeFailure(
    outcome: SecureExecutionOutcome,
    httpStatus: number,
    context?: SecureExecutionFailureContext,
  ): ProtocolError {
    const mapping = mapSecureStatus(outcome, httpStatus, context);
    return {
      code: mapping.code,
      message: outcome.error?.message ?? `Secure execution ${outcome.status}`,
      retryable: outcome.status === "cancelled" ? false : outcome.retryable,
      correlationId: outcome.correlationId,
      details: {
        ...buildFailureDetails(outcome, httpStatus, context),
        ...(mapping.exitCode === undefined ? {} : { reason: "command_exited", exitCode: mapping.exitCode }),
        ...mapping.rejection,
      },
    };
  }

  toContractViolation(
    httpStatus: number,
    message: string,
    context?: SecureExecutionFailureContext,
  ): ProtocolError {
    return {
      code: "internal_error",
      message,
      retryable: true,
      correlationId: null,
      details: {
        failureKind: "secure_execution_contract_violation",
        httpStatus,
        plugin: context?.plugin ?? null,
        action: context?.action ?? null,
        runId: context?.runId ?? null,
        workspaceScope: context?.workspaceScope ?? null,
      },
    };
  }
}

function mapSecureStatus(
  outcome: SecureExecutionOutcome,
  httpStatus: number,
  context?: SecureExecutionFailureContext,
): {
  code: ProtocolError["code"];
  exitCode?: number;
  rejection?: z.infer<typeof EmptyCommandRejection>;
} {
  switch (outcome.status) {
    case "sandbox_unavailable":
      return { code: "worker_unavailable" };
    case "timeout":
      return { code: "command_timed_out" };
    case "cancelled":
      return { code: "command_cancelled" };
    case "failure": {
      const error = outcome.error;
      if (error?.code === "TOOL_POLICY_DENIED" || error?.code === "WORKSPACE_SCOPE_MISMATCH") {
        return { code: "policy_denied" };
      }
      // Only explicit, final plugin outcomes are actionable by the model.
      // A generic failure could mean a write or its acknowledgement was lost.
      if (httpStatus !== 422 || outcome.retryable || !context) return { code: "internal_error" };
      const bash = context.plugin === "bash" && context.action === "run";
      const filesystem = context.plugin === "filesystem";
      if (error?.code === "TOOL_FILE_NOT_FOUND" && filesystem &&
          (context.action === "read_file" || context.action === "list_files" ||
           context.action === "glob" || context.action === "grep")) {
        return { code: "file_not_found" };
      }
      if (error?.code === "TOOL_COMMAND_EXITED" && bash) {
        const command = CommandExit.safeParse(error.details);
        if (command.success) return { code: "command_failed", exitCode: command.data.exitCode };
      }
      if (error?.code === "TOOL_INPUT_INVALID" && (filesystem || bash)) {
        if (error.details === undefined) return { code: "validation_failed" };
        const rejection = EmptyCommandRejection.safeParse(error.details);
        if (bash && rejection.success) return { code: "validation_failed", rejection: rejection.data };
      }
      return { code: "internal_error" };
    }
    case "success":
      throw new Error(
        "A successful secure execution cannot be mapped as a failure.",
      );
  }
}

function buildFailureDetails(
  outcome: SecureExecutionOutcome,
  httpStatus: number,
  context?: SecureExecutionFailureContext,
): JsonRecord {
  return {
    secureStatus: outcome.status,
    secureCode: outcome.error?.code ?? null,
    secureDetails: toJsonValue(outcome.error?.details),
    httpStatus,
    taskId: outcome.taskId,
    leaseId: outcome.leaseId,
    secureCorrelationId: outcome.correlationId,
    plugin: context?.plugin ?? null,
    action: context?.action ?? null,
    runId: context?.runId ?? null,
    workspaceScope: context?.workspaceScope ?? null,
  };
}

function toJsonValue(value: unknown): JsonRecord[string] {
  if (value === undefined) return null;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) {
    return value.map(toJsonValue);
  }
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        toJsonValue(entry),
      ]),
    );
  }
  return String(value);
}
