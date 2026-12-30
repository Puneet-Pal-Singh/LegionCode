import { isTeamRead, isTeamTool, parseTeamRequest, type HostedTeamPort } from "../tools/HostedTeamTools.js";
import { isPullRequestTool, parsePullRequestCommand, type PullRequestPort } from "../tools/PullRequestTools.js";
import type { RunCapabilityManifest } from "../capabilities/RuntimeCapabilityManifest.js";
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
  readonly workerCheckout?: string;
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
  private readonly checkouts = new Map<string, Awaited<ReturnType<NonNullable<RuntimeExecutionService["openWorker"]>>>>();
  private readonly opening = new Map<string, Promise<void>>();
  private workersSealed = false;
  private closingWorkers?: Promise<void>;
  private retirementUnknown = false;

  get supportsWorkerCheckouts() { return Boolean(this.input.executor.openWorker); }

  async openWorker(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.dispatchSealed || this.workersSealed) throw new Error("Worker checkout dispatch closed");
    if (this.checkouts.has(id)) return;
    if (this.opening.has(id)) throw new Error("Worker checkout already opening");
    const pending = this.acquireWorker(id, signal);
    this.opening.set(id, pending);
    try {
      await pending;
    } finally {
      this.opening.delete(id);
    }
  }

  private async acquireWorker(id: string, signal: AbortSignal) {
    if (!this.input.executor.openWorker) throw new Error("Private worker checkout unavailable");
    const lease = await this.input.executor.openWorker(id, signal);
    if (this.dispatchSealed || this.workersSealed || this.checkouts.has(id) || signal.aborted ||
        lease.executor === this.input.executor) {
      try {
        await lease.close();
      } catch (error) {
        this.retirementUnknown = true;
        throw error;
      }
      throw new Error("Invalid or cancelled worker checkout");
    }
    this.checkouts.set(id, lease);
  }

  closeWorkers() {
    this.workersSealed = true;
    return this.closingWorkers ??= this.drainWorkers();
  }

  private async drainWorkers() {
    // Once sealed, late acquisitions retire themselves before rejecting.
    // The host separately accounts for issuance without a returned handle.
    await Promise.allSettled(this.opening.values());
    const results = await Promise.allSettled([...this.checkouts].map(async ([id, lease]) => {
      await lease.close();
      this.checkouts.delete(id);
    }));
    if (this.retirementUnknown || results.some(result => result.status === "rejected"))
      throw new Error("Worker checkout closure unconfirmed");
  }
  constructor(
    private readonly input: {
      readonly executor: RuntimeExecutionService;
      readonly buildTools?: HostedBuildTools;
      readonly hostedTeam?: HostedTeamPort;
      readonly pullRequests?: PullRequestPort;
      readonly webSearch?: WebSearchPort;
      readonly manifest: RunCapabilityManifest;
      readonly scope: RuntimeWorkspaceScope;
    },
  ) {}

  async awaitQuiescence(input: { readonly turnId: string; readonly timeoutMs: number }, uncertainCancellation: boolean): Promise<boolean> {
    if (input.turnId !== this.input.scope.executionScope.turnId) return false;
    this.dispatchSealed = true;
    if (this.retirementUnknown || this.opening.size || this.checkouts.size) return false;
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
          if (plugin === "internal" && action === discoveryDefinition.route.action) {
            input.signal?.throwIfAborted();
            if (!this.input.buildTools) throw new Error("Tool discovery unavailable.");
            return this.input.buildTools.discover(payload);
          }
          if (plugin === "internal" && isTeamTool(action)) {
            const port = this.input.hostedTeam;
            if (!port || !this.input.buildTools || (!isTeamRead(action) && !await this.claimIntegration(payload, input)))
              return { metadata: { success: false, runtimeFailure: toPublicProtocolError({ code: "policy_denied" }) } };
            // Live catalog checks can include cold container startup. The
            // parent deadline and cancellation signal remain authoritative.
            const timeout = action === "task_status" || action === "task_stop" || action === "task_report" ? 30_000 : 270_000;
            const signal = AbortSignal.any([AbortSignal.timeout(timeout), ...(input.signal ? [input.signal] : [])]);
            signal.throwIfAborted();
            try {
              return { output: await port(parseTeamRequest(action, payload, input.approval?.toolCallId), signal) };
            } catch {
              signal.throwIfAborted();
              return { metadata: { success: false, runtimeFailure: toPublicProtocolError({ code: "tool_unavailable_in_backend" }) } };
            }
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
          input.signal?.throwIfAborted();
          const executor = input.workerCheckout === undefined ? this.input.executor :
            this.checkouts.get(input.workerCheckout)?.executor;
          if (!executor || (input.workerCheckout !== undefined && this.workersSealed))
            throw new Error("Worker checkout is not active");
          return executor.execute(plugin, action, payload, {
            scope: this.input.scope.executionScope,
            onOutput: input.onOutput,
            signal: input.signal,
          });
        },
      });
      if (await input.isCancelled?.()) {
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
          "executor_failed",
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
          output: { content: result.output, metadata: result.metadata },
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
      manifest.networkPolicy.mode === "deny" ||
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
