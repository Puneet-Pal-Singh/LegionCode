import type { Sandbox } from "@cloudflare/sandbox";
import type { IPlugin, PluginExecutionContext } from "../interfaces/types";
import type {
  LeaseReleaseResult,
  SandboxExecutionPort,
  TaskExecutionHooks,
  TaskExecutionInput,
  TaskExecutionResult,
} from "../ports/SandboxExecutionPort";
import {
  createSandboxLease,
  isLeaseExpired,
  workspaceLeaseKey,
  sameSandboxExecutionLease,
  type SandboxExecutionLease,
  type SandboxExecutionLeaseRequest,
} from "../ports/SandboxExecutionLease";
import { sanitizeLogText } from "../core/security/LogSanitizer";

interface TaskActionMapping {
  pluginName: string;
  method: string;
}

type TerminationReason = "cancelled" | "timeout";

const SANDBOX_DESTROY_TIMEOUT_MS = 15_000;
const DEFAULT_TASK_TIMEOUT_MS = 30_000;

interface ActiveTaskExecution {
  leaseId: string;
  taskId: string;
  abortController: AbortController;
  terminationReason?: TerminationReason;
  readonly quiescence: Promise<void>;
  readonly resolveQuiescence: () => void;
  pluginSettled: boolean;
  executionSettled: boolean;
  pluginOperation?: Promise<unknown>;
}

interface ToolboxPayloadContext {
  __toolbox: { callId: string; runId?: string; toolName: string };
}

class TaskInterruptedError extends Error {
  constructor(readonly reason: TerminationReason) {
    super(reason === "timeout" ? "Sandbox task timed out" : "Sandbox task cancelled");
    this.name = "TaskInterruptedError";
  }
}

export class SandboxLeaseError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly correlationId: string,
  ) {
    super(message);
    this.name = "SandboxLeaseError";
  }
}

export class CloudflareSandboxExecutionAdapter implements SandboxExecutionPort {
  private readonly activeExecutions = new Map<string, ActiveTaskExecution>();
  private readonly taskTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly leases = new Map<string, SandboxExecutionLease>();
  // Revocation is sticky on this existing owner; it is not release evidence.
  private readonly fencedMarkedLeases = new Set<string>();
  private readonly mutationQueues = new Map<string, Set<() => void>>();

  constructor(
    private readonly sandbox: Sandbox,
    private readonly plugins: Map<string, IPlugin>,
    initialLease?: SandboxExecutionLease,
  ) {
    if (initialLease) this.registerLease(initialLease);
  }

  registerLease(lease: SandboxExecutionLease): void {
    if (this.fencedMarkedLeases.has(lease.leaseId)) throw new SandboxLeaseError(
      "SANDBOX_LEASE_FENCED", "The original marked lease is closed to creators", false, lease.correlationId);
    const existing = this.leases.get(lease.leaseId);
    if (existing && (workspaceLeaseKey(existing) !== workspaceLeaseKey(lease) ||
      ((existing.executionDomainDigest !== undefined || lease.executionDomainDigest !== undefined) && !sameSandboxExecutionLease(existing, lease)))) {
      throw new SandboxLeaseError(
        "SANDBOX_LEASE_COLLISION",
        "A lease id cannot be rebound to a different workspace run-attempt",
        false,
        lease.correlationId,
      );
    }
    this.leases.set(lease.leaseId, lease.executionDomainDigest !== undefined
      ? Object.freeze({ ...lease, workspaceScope: Object.freeze({ ...lease.workspaceScope }) }) : lease);
  }

  async acquireLease(
    request: SandboxExecutionLeaseRequest,
  ): Promise<SandboxExecutionLease> {
    const lease = await createSandboxLease(request);
    this.registerLease(lease);
    return lease;
  }

  async executeTask(
    leaseId: string,
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
  ): Promise<TaskExecutionResult> {
    if (leaseId !== input.lease.leaseId || !this.isActiveLease(input.lease)) {
      return this.leaseFailure(input);
    }
    return input.lease.mutationMode === "serialized"
      ? this.executeSerializedTask(input, hooks)
      : this.executeTaskWithLease(input, hooks);
  }

  async cancelTask(leaseId: string, taskId: string): Promise<boolean> {
    const active = this.activeExecutions.get(this.executionKey(leaseId, taskId));
    if (!active || active.terminationReason === "timeout") return false;
    active.terminationReason = "cancelled";
    active.abortController.abort();
    return await waitForQuiescence(active, 2_000);
  }

  async getHealth(_leaseId: string): Promise<{ healthy: boolean }> {
    return { healthy: this.plugins.size > 0 && this.leases.size > 0 };
  }

  async cleanup(leaseId: string): Promise<void> {
    // Synchronous before all closing awaits; queued dispatch checks it again.
    if (this.leases.get(leaseId)?.executionDomainDigest !== undefined) this.fencedMarkedLeases.add(leaseId);
    for (const [key, active] of this.activeExecutions) {
      if (active.leaseId !== leaseId) continue;
      active.terminationReason = "cancelled";
      active.abortController.abort();
      const timeout = this.taskTimeouts.get(key);
      if (timeout) clearTimeout(timeout);
      this.taskTimeouts.delete(key);
    }
  }

  async releaseLease(
    leaseId: string,
    options: { destroySandbox?: boolean } = {},
  ): Promise<LeaseReleaseResult> {
    const lease = this.leases.get(leaseId);
    if (!lease) return { released: false, sandboxReleased: false };
    if (lease.executionDomainDigest !== undefined) {
      await this.cleanup(leaseId);
      return { released: false, sandboxReleased: false };
    }
    await this.cleanup(leaseId);
    this.leases.delete(leaseId);
    const sandboxReleased = this.leases.size === 0;
    if (sandboxReleased && options.destroySandbox !== false) {
      await destroySandbox(this.sandbox);
    }
    return { released: true, sandboxReleased };
  }

  private async executeTaskWithLease(
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
    retainMutationUntil?: (pluginSettlement: Promise<void>) => void,
  ): Promise<TaskExecutionResult> {
    const { lease } = input;
    // A serialized mutation can wait behind earlier work. The initial check
    // in executeTask() is therefore insufficient: validate the exact lease
    // again after the queue wait and immediately before dispatching the plugin.
    if (!this.isActiveLease(lease)) return this.leaseFailure(input);
    const startedAt = Date.now();
    let resolveQuiescence!: () => void;
    const quiescence = new Promise<void>((resolve) => {
      resolveQuiescence = resolve;
    });
    const active: ActiveTaskExecution = {
      leaseId: lease.leaseId,
      taskId: input.taskId,
      abortController: new AbortController(),
      quiescence,
      resolveQuiescence,
      pluginSettled: false,
      executionSettled: false,
    };
    const key = this.executionKey(lease.leaseId, input.taskId);
    this.activeExecutions.set(key, active);
    const timeoutMs = input.timeout ?? DEFAULT_TASK_TIMEOUT_MS;
    this.taskTimeouts.set(
      key,
      setTimeout(() => {
        active.terminationReason = "timeout";
        active.abortController.abort();
      }, timeoutMs),
    );

    try {
      const mapping = getTaskActionMapping(input.action);
      if (!mapping) return this.failure(input, "UNKNOWN_ACTION", `Unknown task action: ${input.action}`);
      const plugin = this.plugins.get(mapping.pluginName);
      if (!plugin) return this.failure(input, "PLUGIN_NOT_FOUND", `Plugin not found: ${mapping.pluginName}`);
      const pluginOperation = this.invokePlugin(
        plugin,
        mapping,
        input,
        active.abortController.signal,
        hooks,
      );
      active.pluginOperation = pluginOperation;
      retainMutationUntil?.(active.quiescence);
      void pluginOperation.then(
        () => this.markPluginSettled(key, active),
        () => this.markPluginSettled(key, active),
      );
      const output = await raceWithAbort(
        pluginOperation,
        active.abortController.signal,
        () => new TaskInterruptedError(active.terminationReason ?? "cancelled"),
      );
      return {
        taskId: input.taskId,
        leaseId: lease.leaseId,
        correlationId: lease.correlationId,
        status: "success",
        retryable: false,
        output: typeof output === "string" ? output : JSON.stringify(output),
        metrics: { duration: Date.now() - startedAt },
      };
    } catch (error) {
      const duration = Date.now() - startedAt;
      if (error instanceof TaskInterruptedError) {
        return {
          taskId: input.taskId,
          leaseId: lease.leaseId,
          correlationId: lease.correlationId,
          status: error.reason,
          retryable: error.reason === "timeout",
          error: {
            code: error.reason === "timeout" ? "SANDBOX_TIMEOUT" : "SANDBOX_ABORTED",
            message: error.message,
          },
          metrics: { duration },
        };
      }
      const normalized = normalizeError(error);
      if (isSandboxUnavailable(error, normalized)) {
        if (!input.borrowedLease) {
          await this.releaseLease(lease.leaseId, { destroySandbox: false });
        }
        return {
          taskId: input.taskId,
          leaseId: lease.leaseId,
          correlationId: lease.correlationId,
          status: "sandbox_unavailable",
          retryable: true,
          error: {
            code: "SANDBOX_UNAVAILABLE",
            message: "Sandbox container became unavailable during execution",
            details: normalized.details,
          },
          metrics: { duration },
        };
      }
      return {
        taskId: input.taskId,
        leaseId: lease.leaseId,
        correlationId: lease.correlationId,
        status: "failure",
        retryable: false,
        error: normalized,
        metrics: { duration },
      };
    } finally {
      active.executionSettled = true;
      if (!active.pluginOperation) this.markPluginSettled(key, active);
      if (active.pluginSettled) this.activeExecutions.delete(key);
      const timeout = this.taskTimeouts.get(key);
      if (timeout) clearTimeout(timeout);
      this.taskTimeouts.delete(key);
    }
  }

  private markPluginSettled(key: string, active: ActiveTaskExecution): void {
    if (active.pluginSettled) return;
    active.pluginSettled = true;
    active.resolveQuiescence();
    if (active.executionSettled) this.activeExecutions.delete(key);
  }

  private isActiveLease(lease: SandboxExecutionLease): boolean {
    if (this.fencedMarkedLeases.has(lease.leaseId)) return false;
    const stored = this.leases.get(lease.leaseId);
    return (
      stored !== undefined &&
      ((stored.executionDomainDigest === undefined && lease.executionDomainDigest === undefined) || sameSandboxExecutionLease(stored, lease)) &&
      stored.owner === lease.owner &&
      stored.correlationId === lease.correlationId &&
      stored.expiresAt === lease.expiresAt &&
      stored.generation === lease.generation &&
      workspaceLeaseKey(stored) === workspaceLeaseKey(lease) &&
      !isLeaseExpired(stored)
    );
  }

  private leaseFailure(input: TaskExecutionInput): TaskExecutionResult {
    return {
      taskId: input.taskId,
      leaseId: input.lease.leaseId,
      correlationId: input.lease.correlationId,
      status: "sandbox_unavailable",
      retryable: true,
      error: {
        code: "SANDBOX_LEASE_REQUIRED",
        message: "An active sandbox execution lease is required",
      },
    };
  }

  private failure(
    input: TaskExecutionInput,
    code: string,
    message: string,
  ): TaskExecutionResult {
    return {
      taskId: input.taskId,
      leaseId: input.lease.leaseId,
      correlationId: input.lease.correlationId,
      status: "failure",
      retryable: false,
      error: { code, message },
    };
  }

  private executionKey(leaseId: string, taskId: string): string {
    return `${leaseId}:${taskId}`;
  }

  private async executeSerializedTask(
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
  ): Promise<TaskExecutionResult> {
    const workspaceKey = workspaceLeaseKey(input.lease);
    const queued = this.mutationQueues.get(workspaceKey);
    const waiters = queued ?? new Set<() => void>();
    const waitMs = Math.min(
      input.timeout ?? DEFAULT_TASK_TIMEOUT_MS,
      input.lease.expiresAt - Date.now(),
    );
    const waitDeadline = performance.now() + waitMs;
    if (queued) {
      if (waitMs <= 0 || !(await waitForMutationSlot(waiters, waitMs))) {
        return this.mutationWaitFailure(input);
      }
    } else {
      this.mutationQueues.set(workspaceKey, waiters);
      await Promise.resolve();
    }

    let pluginSettlement = Promise.resolve();
    try {
      if (queued && (performance.now() >= waitDeadline || !this.isActiveLease(input.lease))) {
        return this.mutationWaitFailure(input);
      }
      return await this.executeTaskWithLease(input, hooks, (settlement) => {
        pluginSettlement = settlement;
      });
    } finally {
      // The original plugin alone controls handoff. Expired waiters only
      // remove their own pending slot.
      void pluginSettlement.then(() => {
        const next = waiters.values().next();
        if (next.done) {
          this.mutationQueues.delete(workspaceKey);
        } else {
          waiters.delete(next.value);
          next.value();
        }
      });
    }
  }

  private mutationWaitFailure(input: TaskExecutionInput): TaskExecutionResult {
    const error = isLeaseExpired(input.lease)
      ? {
          code: "SANDBOX_LEASE_EXPIRED",
          message: "The sandbox lease expired before the task could start",
        }
      : this.isActiveLease(input.lease)
        ? {
            code: "SANDBOX_MUTATION_BUSY",
            message: "The workspace is still busy with an earlier mutation",
          }
        : {
            code: "SANDBOX_LEASE_REQUIRED",
            message: "The sandbox lease closed before the task could start",
          };
    // An unstarted task never signals that the sandbox should be replaced.
    return {
      taskId: input.taskId,
      leaseId: input.lease.leaseId,
      correlationId: input.lease.correlationId,
      status: "timeout",
      retryable: true,
      error,
    };
  }

  private async invokePlugin(
    plugin: IPlugin,
    mapping: TaskActionMapping,
    input: TaskExecutionInput,
    signal: AbortSignal,
    hooks?: TaskExecutionHooks,
  ): Promise<unknown> {
    if (mapping.method === "execute") {
      const pluginAction = resolveExecutePayloadAction(input.action, input.params);
      const runId = input.params.runId;
      if (typeof runId !== "string" || runId.length === 0) {
        throw { code: "INVALID_INPUT", message: "runId is required for plugin execution" };
      }
      if (runId !== input.lease.workspaceScope.runId) {
        throw {
          code: "WORKSPACE_SCOPE_MISMATCH",
          message: "Plugin run id does not match the active server-issued workspace scope",
        };
      }
      const pluginContext: PluginExecutionContext = {
        workspaceScope: input.lease.workspaceScope,
        ...(input.borrowedLease ? { borrowedLease: true } : {}),
      };
      let logDrain = Promise.resolve();
      const result = await plugin.execute(
        this.sandbox,
        {
          ...input.params,
          action: pluginAction,
          __toolbox: { callId: input.taskId, runId, toolName: `${mapping.pluginName}.${pluginAction}` },
        } as Record<string, unknown> & { action: string } & ToolboxPayloadContext,
        (entry) => {
          const normalized = normalizeLogEntry(entry);
          if (normalized) logDrain = logDrain.then(() => hooks?.onLog?.(normalized));
        },
        pluginContext,
      );
      await logDrain;
      if (!result.success) throw { code: "PLUGIN_EXECUTION_FAILED", message: result.error ?? `Plugin ${mapping.pluginName} execution failed`, details: result.logs };
      return result.output ?? "";
    }
    const method = (plugin as unknown as Record<string, unknown>)[mapping.method];
    if (typeof method !== "function") throw { code: "METHOD_NOT_FOUND", message: `Method ${mapping.method} not found on plugin ${mapping.pluginName}` };
    return (method as (leaseId: string, params: Record<string, unknown>, options: { signal: AbortSignal }) => Promise<unknown>).call(
      plugin,
      input.lease.leaseId,
      { ...input.params, __toolbox: { callId: input.taskId, runId: typeof input.params.runId === "string" ? input.params.runId : undefined, toolName: input.action } },
      { signal },
    );
  }
}

function waitForMutationSlot(waiters: Set<() => void>, waitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const admit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiters.delete(admit);
      resolve(false);
    }, waitMs);
    waiters.add(admit);
  });
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  createError: () => Error,
): Promise<T> {
  if (signal.aborted) return Promise.reject(createError());
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(createError());
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function waitForQuiescence(
  active: ActiveTaskExecution,
  timeoutMs: number,
): Promise<boolean> {
  if (active.pluginSettled) return true;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      active.quiescence,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Plugin did not quiesce")), timeoutMs);
      }),
    ]);
    return active.pluginSettled;
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function destroySandbox(sandbox: Sandbox): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sandbox.destroy(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Sandbox cleanup timed out")),
          SANDBOX_DESTROY_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function resolveExecutePayloadAction(action: string, params: Record<string, unknown>): string {
  const requested = params.action;
  if (typeof requested === "string" && requested.trim().length > 0) return requested.trim();
  if (!action.includes(".")) return action;
  throw { code: "INVALID_INPUT", message: "action is required for execute-style plugin routing" };
}

function getTaskActionMapping(action: string): TaskActionMapping | null {
  const parts = action.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) return { pluginName: parts[0], method: parts[1] };
  const legacy: Record<string, TaskActionMapping> = {
    read_file: { pluginName: "filesystem", method: "execute" }, write_file: { pluginName: "filesystem", method: "execute" },
    edit_file: { pluginName: "filesystem", method: "execute" }, multi_edit: { pluginName: "filesystem", method: "execute" },
    format_file: { pluginName: "filesystem", method: "execute" },
    list_files: { pluginName: "filesystem", method: "execute" }, make_dir: { pluginName: "filesystem", method: "execute" },
    git_status: { pluginName: "git", method: "execute" }, git_diff: { pluginName: "git", method: "execute" }, git_commit: { pluginName: "git", method: "execute" }, git_push: { pluginName: "git", method: "execute" },
    execute_python: { pluginName: "python", method: "execute" }, execute_node: { pluginName: "node", method: "execute" }, execute_rust: { pluginName: "rust", method: "execute" },
  };
  return legacy[action] ?? null;
}

function normalizeLogEntry(entry: string | { message: string; source?: "stdout" | "stderr" }): { message: string; source?: "stdout" | "stderr" } | null {
  if (typeof entry === "string") {
    return entry.length > 0 ? { message: sanitizeLogText(entry) } : null;
  }
  return entry.message.length > 0
    ? { ...entry, message: sanitizeLogText(entry.message) }
    : null;
}

function normalizeError(error: unknown): { code: string; message: string; details?: unknown } {
  if (error instanceof Error) {
    const typed = error as Error & { code?: unknown; details?: unknown };
    return { code: typeof typed.code === "string" ? typed.code : "EXECUTION_ERROR", message: error.message, details: typed.details ?? error.stack };
  }
  if (typeof error === "string") return { code: "EXECUTION_ERROR", message: error };
  if (error && typeof error === "object" && "code" in error && "message" in error && typeof error.code === "string" && typeof error.message === "string") return { code: error.code, message: error.message, details: "details" in error ? error.details : undefined };
  return { code: "EXECUTION_ERROR", message: "Unknown error during task execution", details: error };
}

function isSandboxUnavailable(error: unknown, normalized: { code: string; message: string }): boolean {
  if (normalized.code === "SANDBOX_UNAVAILABLE" || normalized.code === "CONTAINER_EXITED") return true;
  if (error && typeof error === "object" && "exitCode" in error && error.exitCode === 137) return true;
  return /(?:exit|status|code)[ =:]*(?:137)\b/i.test(normalized.message);
}
