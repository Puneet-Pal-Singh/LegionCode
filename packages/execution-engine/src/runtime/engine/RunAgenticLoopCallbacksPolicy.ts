import { RUN_WORKFLOW_STEPS } from "@repo/shared-types";
import { isCodingToolId } from "../tools/CodingToolRegistry.js";
import { executeAgenticLoopTool } from "./AgenticLoopToolExecutor.js";
import {
  AgenticLoopCancelledError,
  type AgenticLoopProviderRetryEvent,
} from "./AgenticLoop.js";
import { getToolPresentation } from "../lib/ToolPresentation.js";
import type { Run } from "../run/index.js";
import type { RunRepository } from "../run/index.js";
import type { RuntimeExecutionService, TaskResult } from "../types.js";
import type { RunEventRecorder } from "../events/index.js";
import type { PermissionApprovalStore } from "./PermissionApprovalStore.js";
import { resolveRunPermissionContext } from "./RunPermissionContextPolicy.js";
import { evaluateToolPermission } from "./RunRiskyActionPolicy.js";
import { PermissionGateError } from "./PermissionGateError.js";
import {
  ensureApprovalResolvedEventRecorded,
  waitForApprovalDecision,
} from "./RunApprovalWaitPolicy.js";
import type { RunEngineEnv } from "./RunEngineTypes.js";
import { recordLifecycleStep } from "./RunMetadataPolicy.js";
import { redactUserFacingOutput } from "./RunOutputRedactor.js";

interface AgenticLoopToolCall {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
}

interface AgenticLoopCallbacks {
  executeTool?: (toolCall: AgenticLoopToolCall) => Promise<TaskResult>;
  onAssistantMessage: (content: string) => Promise<void>;
  onProgress: (progress: AgenticLoopProgress | null) => Promise<void>;
  onProviderRetry: (event: AgenticLoopProviderRetryEvent) => Promise<void>;
  onToolRequested: (toolCall: AgenticLoopToolCall) => Promise<void>;
  onToolStarted: (toolCall: AgenticLoopToolCall) => Promise<void>;
  onToolCompleted: (
    toolCall: AgenticLoopToolCall,
    result: unknown,
    executionTimeMs: number,
  ) => Promise<void>;
  onToolFailed: (
    toolCall: AgenticLoopToolCall,
    error: string,
    executionTimeMs: number,
  ) => Promise<void>;
}

interface AgenticLoopProgress {
  phase: "planning" | "execution" | "synthesis";
  label: string;
  summary: string;
  status: "active" | "completed";
}

export function buildAgenticLoopCallbacks(input: {
  run: Run;
  directExecutionService?: RuntimeExecutionService;
  runEventRecorder: RunEventRecorder;
  permissionApprovalStore: PermissionApprovalStore;
  runRepo: RunRepository;
  env: RunEngineEnv;
  runId: string;
}): AgenticLoopCallbacks {
  return {
    executeTool: input.directExecutionService
      ? async (toolCall) =>
          executeDirectToolCall({
            run: input.run,
            toolCall,
            directExecutionService: input.directExecutionService!,
            runEventRecorder: input.runEventRecorder,
            permissionApprovalStore: input.permissionApprovalStore,
            runRepo: input.runRepo,
            env: input.env,
            runId: input.runId,
          })
      : undefined,
    onToolRequested: async (toolCall) => {
      const toolPresentation = getToolPresentation(
        toolCall.toolName,
        toolCall.args,
      );
      await input.runEventRecorder.recordToolRequested({
        id: toolCall.id,
        type: toolCall.toolName,
        input: {
          ...toolCall.args,
          description: toolPresentation.description,
          displayText: toolPresentation.displayText,
        },
      });
    },
    onProgress: async (progress) => {
      if (!progress) {
        return;
      }
      await input.runEventRecorder.recordRunProgress(
        progress.phase,
        progress.label,
        progress.summary,
        progress.status,
      );
    },
    onProviderRetry: async (event) => {
      await input.runEventRecorder.recordRunProgress(
        RUN_WORKFLOW_STEPS.EXECUTION,
        "Retrying model request",
        "The provider returned an unusable response. Retrying once before pausing the run.",
        "completed",
        {
          displayMode: "debug",
          metadata: {
            code: "MODEL_UNUSABLE_RESPONSE",
            retryable: true,
            providerId: event.providerId,
            modelId: event.modelId,
            anomalyCode: event.anomalyCode,
            finishReason: event.finishReason,
            statusCode: event.statusCode,
            attempt: event.attempt,
            nextAttempt: event.nextAttempt,
            maxAttempts: event.maxAttempts,
            retryCount: event.retryCount,
          },
        },
      );
    },
    onAssistantMessage: async (content) => {
      const redactedContent = redactUserFacingOutput(content).trim();
      if (!redactedContent) {
        return;
      }
      await input.runEventRecorder.recordMessageEmitted(
        "assistant",
        redactedContent,
        undefined,
        {
          phase: "commentary",
          status: "completed",
        },
      );
    },
    onToolStarted: async (toolCall) => {
      await input.runEventRecorder.recordToolStarted({
        id: toolCall.id,
        type: toolCall.toolName,
      });
    },
    onToolCompleted: async (toolCall, result, executionTimeMs) => {
      await input.runEventRecorder.recordToolCompleted(
        {
          id: toolCall.id,
          type: toolCall.toolName,
        },
        result,
        executionTimeMs,
      );
    },
    onToolFailed: async (toolCall, error, executionTimeMs) => {
      await input.runEventRecorder.recordToolFailed(
        {
          id: toolCall.id,
          type: toolCall.toolName,
        },
        error,
        executionTimeMs,
      );
    },
  };
}

async function executeDirectToolCall(input: {
  run: Run;
  toolCall: AgenticLoopToolCall;
  directExecutionService: RuntimeExecutionService;
  runEventRecorder: RunEventRecorder;
  permissionApprovalStore: PermissionApprovalStore;
  runRepo: RunRepository;
  env: RunEngineEnv;
  runId: string;
}): Promise<TaskResult> {
  const toolPresentation = getToolPresentation(
    input.toolCall.toolName,
    input.toolCall.args,
  );
  if (!isCodingToolId(input.toolCall.toolName)) {
    throw new Error(
      `Unsupported direct agentic tool: ${input.toolCall.toolName}`,
    );
  }

  const permissionState =
    input.run.metadata.permissionContext?.state ??
    resolveRunPermissionContext(input.run.input).state;
  const permissionResult = await evaluateToolPermission({
    runId: input.run.id,
    sessionId: input.run.sessionId,
    origin: "agent",
    productMode: permissionState.productMode,
    workflowIntent: permissionState.workflowIntent,
    toolName: input.toolCall.toolName,
    toolArgs: input.toolCall.args,
    ownerUserId: input.run.metadata.actorUserId,
    approvalStore: input.permissionApprovalStore,
  });
  if (permissionResult.kind === "ask") {
    recordLifecycleStep(
      input.run,
      "APPROVAL_WAIT",
      "structured approval request emitted",
    );
    await input.runEventRecorder.recordApprovalRequested(
      permissionResult.request,
    );
    const approvalOutcome = await waitForApprovalDecision({
      request: permissionResult.request,
      env: input.env,
      runId: input.runId,
      runRepo: input.runRepo,
      permissionApprovalStore: input.permissionApprovalStore,
    });
    if (
      approvalOutcome.outcome === "approved" ||
      approvalOutcome.outcome === "denied" ||
      approvalOutcome.outcome === "aborted"
    ) {
      await ensureApprovalResolvedEventRecorded({
        runEventRecorder: input.runEventRecorder,
        requestId: permissionResult.request.requestId,
        decision:
          approvalOutcome.decision ??
          (approvalOutcome.outcome === "approved"
            ? "allow_once"
            : approvalOutcome.outcome === "aborted"
              ? "abort"
              : "deny"),
        status:
          approvalOutcome.outcome === "approved"
            ? "approved"
            : approvalOutcome.outcome === "aborted"
              ? "aborted"
              : "denied",
      });
    }
    if (approvalOutcome.outcome === "approved") {
      // Continue with the original tool call after approval is granted.
    } else if (approvalOutcome.outcome === "timed_out") {
      throw PermissionGateError.fromAsk(permissionResult.request);
    } else if (approvalOutcome.outcome === "cancelled") {
      throw new AgenticLoopCancelledError(
        "Run was cancelled while waiting for approval.",
      );
    } else if (approvalOutcome.outcome === "aborted") {
      throw PermissionGateError.fromDeny("Approval request was aborted.");
    } else {
      throw PermissionGateError.fromDeny("Approval request was denied.");
    }
  }

  if (permissionResult.kind === "deny") {
    throw PermissionGateError.fromDeny(permissionResult.reason);
  }

  return executeAgenticLoopTool(input.directExecutionService, {
    taskId: input.toolCall.id,
    toolName: input.toolCall.toolName,
    toolInput: {
      description: toolPresentation.description,
      displayText: toolPresentation.displayText,
      ...input.toolCall.args,
      __runtimeFeatureFlags: resolveRuntimeFeatureFlags(
        input.run.input.metadata,
      ),
    },
    onOutputAppended: async (chunk) => {
      await input.runEventRecorder.recordToolOutputAppended(
        {
          id: input.toolCall.id,
          type: input.toolCall.toolName,
        },
        chunk,
      );
    },
  });
}

function resolveRuntimeFeatureFlags(
  metadata: Record<string, unknown> | undefined,
): {
  ghCliLaneEnabled: boolean;
  ghCliCiEnabled: boolean;
  ghCliPrCommentEnabled: boolean;
} {
  const featureFlags =
    metadata?.featureFlags && typeof metadata.featureFlags === "object"
      ? (metadata.featureFlags as Record<string, unknown>)
      : undefined;

  const readBoolean = (value: unknown): boolean | undefined =>
    typeof value === "boolean" ? value : undefined;

  const ghCliLaneEnabled = readBoolean(featureFlags?.ghCliLaneEnabled) ?? false;
  const ghCliCiEnabled =
    readBoolean(featureFlags?.ghCliCiEnabled) ?? ghCliLaneEnabled;
  const ghCliPrCommentEnabled =
    readBoolean(featureFlags?.ghCliPrCommentEnabled) ?? false;
  return {
    ghCliLaneEnabled,
    ghCliCiEnabled,
    ghCliPrCommentEnabled,
  };
}
