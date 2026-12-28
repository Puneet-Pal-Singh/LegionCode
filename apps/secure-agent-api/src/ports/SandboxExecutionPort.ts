import type {
  SandboxExecutionLease,
  SandboxExecutionLeaseRequest,
} from "./SandboxExecutionLease";
import type { NativeCommandCapability } from "../toolbox/contracts/OwnedSandboxCommand";
import type { NativeCommandClosure } from "@repo/shared-types/native-command-closure";

export interface TaskExecutionInput {
  taskId: string;
  action: string;
  params: Record<string, unknown>;
  lease: SandboxExecutionLease;
  timeout?: number;
  retryable?: boolean;
  borrowedLease?: boolean;
  /** Internal server capability; never populated from an HTTP/tool payload. */
  nativeCommands?: NativeCommandCapability;
  workspaceCheck?: import("../runtime/WorkspaceCheck").WorkspaceCheck;
  cloudFiles?: import("../ports/CloudFiles").CloudFiles;
}

export interface TaskExecutionError {
  code: string;
  message: string;
  details?: unknown;
}

export interface TaskExecutionResult {
  taskId: string;
  leaseId: string;
  correlationId: string;
  status: "success" | "failure" | "timeout" | "cancelled" | "sandbox_unavailable";
  retryable: boolean;
  nativeCommandClosure?: NativeCommandClosure;
  output?: string;
  error?: TaskExecutionError;
  metrics?: {
    duration: number;
    memoryUsed?: number;
  };
}

export function unconfirmedOriginalOperation({ taskId, lease }: Pick<TaskExecutionInput, "taskId" | "lease">) {
  return {
    taskId, leaseId: lease.leaseId, correlationId: lease.correlationId,
    status: "sandbox_unavailable", retryable: false,
    error: {
      code: "ORIGINAL_OPERATION_UNCONFIRMED",
      message: "The operation may have completed. Do not replay it. Check the signed task history.",
    },
  } satisfies TaskExecutionResult;
}

export interface TaskExecutionHooks {
  /** Local session owner only. Delivery timeout does not settle this promise. */
  retainOriginal?: (quiescence: Promise<void>, signal: AbortSignal) => void;
  /** Supplied only by the authenticated session owner, never by task params. */
  reviewedCommit?: (signal: AbortSignal) => Promise<void>;
  onLog?: (entry: {
    message: string;
    source?: "stdout" | "stderr";
  }) => Promise<void> | void;
}

export interface LeaseReleaseResult {
  released: boolean;
  sandboxReleased: boolean;
}

export interface LeaseReleaseOptions {
  destroySandbox?: boolean;
  /** Supplied under the session lock from the durable, revoked owner. */
  closingOriginal?: SandboxExecutionLease;
}

export interface SandboxExecutionPort {
  getNativeCommandClosure?(sessionId: string, lease: SandboxExecutionLease, taskId: string): Promise<NativeCommandClosure | undefined>;
  acquireLease(
    request: SandboxExecutionLeaseRequest,
  ): Promise<SandboxExecutionLease>;
  registerLease(lease: SandboxExecutionLease): void;
  executeTask(
    leaseId: string,
    input: TaskExecutionInput,
    hooks?: TaskExecutionHooks,
  ): Promise<TaskExecutionResult>;
  cancelTask(leaseId: string, taskId: string): Promise<boolean>;
  getHealth(leaseId: string): Promise<{
    healthy: boolean;
    memoryUsed?: number;
    cpuUsage?: number;
  }>;
  cleanup(leaseId: string): Promise<void>;
  releaseLease(
    leaseId: string,
    options?: LeaseReleaseOptions,
  ): Promise<LeaseReleaseResult>;
}
