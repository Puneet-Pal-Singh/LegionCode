import { CommitReviewSchema, type ReviewedGitPort } from "@repo/shared-types";
import { isPullRequestTool, parsePullRequestCommand, type PullRequestPort } from "../tools/PullRequestTools.js";
import type { RunCapabilityManifest } from "../capabilities/RuntimeCapabilityManifest.js";
import { isPlanInspectionTool } from "@repo/runtime-kernel/ports";
import type { WorkerToolApproval, WorkerToolResult } from "@repo/runtime-kernel";
import { createGrantMatcherKey } from "../contracts/RegistryToolAuthorization.js";
import type { HostedBuildTools } from "../tools/HostedBuildTools.js";
import { discoveryDefinition } from "../tools/ToolDiscovery.js";
import { webSearchDefinition } from "../tools/WebSearchTool.js";
import type { WebSearchPort } from "../mcp/ExaWebSearch.js";
import {
  ProtocolErrorSchema,
  toPublicProtocolError,
  type ProtocolError,
} from "@repo/platform-protocol";
import {
  codingToolRegistry,
  type ToolDefinition,
} from "../tools/CodingToolRegistry.js";
import type {
  RuntimeExecutionService,
  TaskResult,
} from "../types.js";
import {
  RuntimeWorkspaceScope,
  RuntimeWorkspaceScopeError,
} from "./RuntimeWorkspaceScope.js";

export type RuntimeToolExecutionResult =
  | { readonly kind: "completed"; readonly result: TaskResult }
  | {
      readonly kind: "failed";
      readonly result: TaskResult;
      readonly code:
        | "tool_not_registered"
        | "tool_unavailable"
        | "invalid_tool_input"
        | "invalid_workspace_path"
        | "workspace_escape_denied"
        | "git_review_refused"
        | "executor_failed";
      readonly retryable: boolean;
      readonly failure?: ProtocolError;
    }
  | { readonly kind: "cancelled"; readonly result: TaskResult };

/** Recovery returns a failed call to the provider. It never replays the operation.
 * Only the executor can confirm that a dispatched command actually finished. */
export function classifyToolFailure(
  result: Extract<RuntimeToolExecutionResult, { kind: "failed" }>,
): Extract<WorkerToolResult, { kind: "failed" }> {
  if (result.code === "git_review_refused" && result.failure) {
    return { kind: "failed", disposition: "recoverable", failure: result.failure };
  }
  if (result.code !== "executor_failed") {
    const code = result.code === "workspace_escape_denied" ? "path_denied"
      : result.code === "tool_unavailable" || result.code === "tool_not_registered"
        ? "tool_unavailable_in_backend" : "validation_failed";
    return { kind: "failed", disposition: "recoverable", failure: toPublicProtocolError({ code }) };
  }
  const failure = result.failure ?? toPublicProtocolError(null);
  const { code, details } = failure;
  const settledExit = code === "command_failed" && details?.secureCode === "TOOL_COMMAND_EXITED" &&
    details.secureStatus === "failure" && details.httpStatus === 422 && !failure.retryable;
  const recoverable = settledExit || details?.reason === "github_pr_unconfirmed" || code === "file_not_found" || code === "validation_failed" ||
    code === "path_denied" || code === "tool_unavailable_in_backend" ||
    (code === "policy_denied" && details?.secureCode === "TOOL_POLICY_DENIED");
  return { kind: "failed", disposition: recoverable ? "recoverable" : "terminal", failure };
}


export interface RuntimeToolGatewayInput {
  readonly taskId: string;
  readonly toolName: string;
  readonly toolInput: Record<string, unknown>;
  readonly approval?: WorkerToolApproval | null;
  readonly onOutput?: (chunk: {
    message: string;
    source?: "stdout" | "stderr";
    timestamp?: number;
  }) => Promise<void> | void;
  readonly isCancelled?: () => boolean | Promise<boolean>;
  readonly signal?: AbortSignal;
}

/** Canonical registry/manifest/scope tool dispatch for kernel turns. */
export class RuntimeToolGateway {
  private readonly dispatchedIntegrations = new Set<string>();

  private dispatchSealed = false;
  constructor(
    private readonly input: {
      readonly executor: RuntimeExecutionService;
      readonly reviewedGit?: ReviewedGitPort;
      readonly buildTools?: HostedBuildTools;
      readonly pullRequests?: PullRequestPort;
      readonly webSearch?: WebSearchPort;
      readonly manifest: RunCapabilityManifest;
      readonly scope: RuntimeWorkspaceScope;
    },
  ) {}

  async awaitQuiescence(input: { readonly turnId: string; readonly timeoutMs: number }, uncertainCancellation: boolean): Promise<boolean> {
    if (input.turnId !== this.input.scope.executionScope.turnId) return false;
    this.dispatchSealed = true;
    if (!this.input.executor.awaitQuiescence) return !uncertainCancellation;
    return await this.input.executor.awaitQuiescence(input);
  }

  async execute(
    input: RuntimeToolGatewayInput,
  ): Promise<RuntimeToolExecutionResult> {
    if (this.dispatchSealed || await input.isCancelled?.()) {
      return {
        kind: "cancelled",
        result: {
          taskId: input.taskId,
          status: "CANCELLED",
          error: {
            code: "turn_cancelled",
            message: "Tool execution was cancelled with its run.",
          },
          completedAt: new Date(),
        },
      };
    }
    const definition = codingToolRegistry.getDefinition(input.toolName);
    if (!definition) {
      return this.failure(
        input.taskId,
        "tool_not_registered",
        `Tool "${input.toolName}" is not registered.`,
        false,
      );
    }
    if (!this.isAvailable(definition) || (this.input.buildTools && !this.input.buildTools.available.has(definition.id))) {
      return this.failure(
        input.taskId,
        "tool_unavailable",
        `Tool "${definition.id}" is unavailable for this run.`,
        false,
      );
    }

    const parsed = definition.inputSchema.safeParse(input.toolInput);
    if (!parsed.success) {
      return this.failure(
        input.taskId,
        "invalid_tool_input",
        `Input for tool "${definition.id}" does not match its registered schema.`,
        false,
      );
    }

    let toolInput: Record<string, unknown>;
    try {
      toolInput = this.input.scope.normalizeToolInput(
        parsed.data as Record<string, unknown>,
      );
    } catch (error) {
      if (error instanceof RuntimeWorkspaceScopeError) {
        return this.failure(input.taskId, error.code, error.message, false);
      }
      throw error;
    }

    try {
      // Validation/cancellation may have yielded while final settlement sealed
      // creators. The executor independently rechecks its physical dispatch gate.
      if (this.dispatchSealed) throw new Error("Native tool dispatch is closed");
      const result = await definition.execute(toolInput, {
        execute: async (plugin, action, payload) => {
          if (action === "git_commit") {
            const { approval } = input;
            const review = CommitReviewSchema.safeParse(approval?.requestMetadata.commitReview);
            if (!this.input.reviewedGit || !approval?.decidedBy || !review.success ||
                review.data.toolCallId !== input.taskId || !approval.reason ||
                !await this.claimIntegration(payload, input))
              throw new Error("A live, single-use approval of the exact staged commit is required.");
            try {
              // The review owner consumes the exact approval and checks expiry
              // after the asynchronous integration claim and checkout checks.
              const receipt = await this.input.reviewedGit.publish(review.data, payload, approval.decidedBy,
                approval.reason, input.signal);
              if ("kind" in receipt) {
                if ((receipt.kind !== "not_dispatched" && receipt.kind !== "parent_changed") || receipt.acknowledgment !== approval.reason)
                  throw new Error("Commit refusal does not match the review");
                return { metadata: { success: false, runtimeFailure: toPublicProtocolError({
                  code: "command_failed", retryable: false, details: { reason: receipt.kind === "parent_changed" ? "git_parent_changed" : "git_review_unavailable" },
                }) } };
              }
              return { output: "Committed " + receipt.commitSha, metadata: { success: true, ...receipt } };
            } catch {
              return { metadata: { success: false, runtimeFailure: toPublicProtocolError({
                code: "command_failed", retryable: false, details: { reason: "git_commit_indeterminate" },
              }) } };
            }
          }
          if (plugin === "internal" && action === discoveryDefinition.route.action) {
            input.signal?.throwIfAborted();
            if (!this.input.buildTools) throw new Error("Tool discovery unavailable.");
            return this.input.buildTools.discover(payload);
          }
          if (plugin === "internal" && isPullRequestTool(action)) {
            const port = this.input.pullRequests;
            if (!port || !await this.claimIntegration(payload, input))
              return { metadata: { success: false, runtimeFailure: toPublicProtocolError({ code: "policy_denied" }) } };
            try {
              const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(input.signal ? [input.signal] : [])]);
              return { output: await port(parsePullRequestCommand(action, payload), signal) };
            } catch {
              return { metadata: { success: false, runtimeFailure: toPublicProtocolError({
                code: "command_failed", details: { reason: "github_pr_unconfirmed" },
              }) } };
            }
          }
          if (plugin === "internal" && action === webSearchDefinition.route.action) {
            return this.executeWebSearch(payload, input);
          }
          try {
            return await this.input.executor.execute(plugin, action, payload, {
              scope: this.input.scope.executionScope,
              onOutput: input.onOutput,
              signal: input.signal,
            });
          } catch (error) {
            // Only a Stop-backed executor abort has the same meaning as a
            // typed cancellation. Reviewed publication settles separately above.
            if (!input.signal?.aborted || !(error instanceof Error) || error.name !== "AbortError")
              throw error;
            return { metadata: { success: false,
              runtimeFailure: toPublicProtocolError({ code: "command_cancelled" }) } };
          }
        },
      });
      if (input.toolName !== "git_commit" && await input.isCancelled?.()) {
        return {
          kind: "cancelled",
          result: {
            taskId: input.taskId,
            status: "CANCELLED",
            error: {
              code: "turn_cancelled",
              message: "Tool execution was cancelled with its run.",
            },
            completedAt: new Date(),
          },
        };
      }
      if (result.metadata.success === false) {
        const runtimeFailure = readRuntimeFailure(result.metadata);
        if (runtimeFailure?.code === "command_cancelled") {
          return {
            kind: "cancelled",
            result: {
              taskId: input.taskId,
              status: "CANCELLED",
              error: {
                code: runtimeFailure.code,
                message: runtimeFailure.message,
              },
              completedAt: new Date(),
            },
          };
        }
        return this.failure(
          input.taskId,
          input.toolName === "git_commit" && (runtimeFailure?.details?.reason === "git_review_unavailable" ||
            runtimeFailure?.details?.reason === "git_parent_changed")
            ? "git_review_refused" : "executor_failed",
          runtimeFailure?.message ?? result.output,
          runtimeFailure?.retryable ?? isRetryable(result.metadata),
          runtimeFailure ?? undefined,
        );
      }
      return {
        kind: "completed",
        result: {
          taskId: input.taskId,
          status: "DONE",
          output: {
            content: result.output,
            // Workers forward metadata only. Keep the dispatched path and either truncation signal.
            metadata: isPlanInspectionTool(definition.id) ? {
              ...result.metadata,
              path: toolInput.path || ".",
              truncated: result.truncated || result.metadata.truncated === true,
            } : result.metadata,
          },
          completedAt: new Date(),
        },
      };
    } catch (error) {
      return this.failure(
        input.taskId,
        "executor_failed",
        error instanceof Error ? error.message : "Tool executor failed.",
        false,
      );
    }
  }

  private async claimIntegration(
    payload: Record<string, unknown>,
    input: RuntimeToolGatewayInput,
  ) {
    const { manifest, scope: { executionScope } } = this.input;
    const { approval, toolName, taskId } = input;
    const metadata = approval?.requestMetadata;
    if (
      (toolName !== "git_commit" && manifest.networkPolicy.mode === "deny") ||
      manifest.approvalPolicy.mode !== "ask" ||
      approval?.decision !== "approved" ||
      approval.timedOut ||
      approval.grantScope ||
      approval.runId !== executionScope.runId ||
      approval.runId !== manifest.runId ||
      approval.turnId !== executionScope.turnId ||
      approval.runAttemptId !== executionScope.runAttemptId ||
      approval.toolCallId !== taskId ||
      metadata?.toolName !== toolName ||
      metadata.grantWorkspaceId !== executionScope.workspaceId ||
      metadata.grantMatcherKey !== await createGrantMatcherKey(toolName, payload) ||
      this.dispatchSealed || input.signal?.aborted ||
      this.dispatchedIntegrations.has(taskId)
    ) return false;
    this.dispatchedIntegrations.add(taskId);
    return true;
  }

  private async executeWebSearch(payload: Record<string, unknown>, input: RuntimeToolGatewayInput) {
    const { webSearch } = this.input;
    const { signal } = input;
    if (!webSearch || !await this.claimIntegration(payload, input))
      return { metadata: { success: false, runtimeFailure: toPublicProtocolError({ code: "policy_denied" }) } };
    const result = await webSearch(payload, signal);
    if (result.kind === "completed") {
      return { output: result.output.content, metadata: result.output.metadata };
    }
    const runtimeFailure = result.kind === "failed"
      ? result.failure
      : toPublicProtocolError({ code: "command_cancelled" });
    return { metadata: { success: false, runtimeFailure } };
  }

  private isAvailable(definition: ToolDefinition): boolean {
    const capability = this.input.manifest.availableTools.find(
      (candidate) => candidate.id === definition.id,
    );
    if (!capability || capability.availability === "disabled") {
      return false;
    }
    return (
      capability.logicalName === definition.id &&
      capability.sandboxClass === definition.sandboxClass &&
      capability.permissionMetadata.domain ===
        definition.permissionMetadata.domain &&
      capability.permissionMetadata.subject ===
        definition.permissionMetadata.subject &&
      capability.permissionMetadata.action ===
        definition.permissionMetadata.action &&
      capability.permissionMetadata.riskLevel ===
        definition.permissionMetadata.riskLevel &&
      definition.requiredBackendCapabilities.every((required) =>
        capability.requiredBackendCapabilities.includes(required),
      )
    );
  }

  private failure(
    taskId: string,
    code: Extract<RuntimeToolExecutionResult, { kind: "failed" }>["code"],
    message: string,
    retryable: boolean,
    failure?: ProtocolError,
  ): Extract<RuntimeToolExecutionResult, { kind: "failed" }> {
    return {
      kind: "failed",
      code,
      retryable,
      ...(failure ? { failure } : {}),
      result: {
        taskId,
        status: "FAILED",
        error: { code: failure?.code ?? code, message },
        completedAt: new Date(),
      },
    };
  }
}

function isRetryable(metadata: Record<string, unknown>): boolean {
  return metadata.retryable === true;
}

function readRuntimeFailure(
  metadata: Record<string, unknown>,
): ProtocolError | null {
  const parsed = ProtocolErrorSchema.safeParse(metadata.runtimeFailure);
  return parsed.success ? parsed.data : null;
}
