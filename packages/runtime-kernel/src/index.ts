export { NativeUserInput } from "./NativeUserInput.js";
export { CanonicalApprovalDeadlinePort } from "./CanonicalApprovalDeadlinePort.js";
export {
  RUNTIME_KERNEL_ERROR_CODES,
  RuntimeKernelError,
  WorkerAuthorityLost,
  RuntimeLifecycleSettlementError,
  toProtocolError,
  type RuntimeKernelErrorCode,
} from "./errors.js";
export {
  type RuntimeLifecycleEventStore,
  type RuntimeGitSnapshotPort,
  type RuntimeGitDiffFile,
  type RuntimeGitWorkspaceSnapshot,
  type RuntimeTurnArtifactPort,
  type ApprovalWaitPort,
  type ContextAssemblyPort,
  type ContextCompactionMode,
  type ContextCompactionPort,
  type ProviderPort,
  type RuntimeKernelClock,
  type RuntimeHookAuditAppender,
  type RuntimeHookAuditEventType,
  type RuntimeHookOrchestrationPort,
  type RuntimeHookTriggerInput,
  type RuntimeHookObservation,
  type ToolAuthorizationPort,
  type WorkerProtocolPort,
} from "./ports.js";
export {
  TurnArtifactSettlementCoordinator,
  type TurnArtifactSettlementResult,
} from "./TurnArtifactSettlementCoordinator.js";
export {
  RuntimeLifecycleCoordinator,
  type RuntimeLifecycleCoordinatorOptions,
} from "./RuntimeLifecycleCoordinator.js";
export {
  RuntimeKernel,
  type RuntimeKernelDependencies,
} from "./RuntimeKernel.js";
export { reconcileProviderContextBudget } from "./ProviderContextBudget.js";
export {
  type AcceptedThreadInput,
  type AppliedThreadInput,
  type ApprovalResolution,
  type WorkerToolApproval,
  type ProviderCallInput,
  type ProviderStep,
  type RuntimeContext,
  type StartTurnInput,
  type StartTurnResult,
  type ToolAuthorizationErrorCode,
  type ToolAuthorizationResult,
  type ToolResult,
  type WorkerToolResult,
} from "./types.js";
export type { DelegatedHarnessPort, HarnessObservationCommitPort, HarnessObservationRecovery } from "./harness/DelegatedHarnessPort.js";
export { DelegatedTurnCoordinator, type DelegatedExecutionDependencies } from "./harness/DelegatedTurnCoordinator.js";
export { createHarnessObservationRecovery } from "./harness/ObservationRecovery.js";
export { HarnessObservationIngestor } from "./harness/HarnessObservationIngestor.js";

export type { HookDefinition } from "@repo/hook-protocol";
export { createHookObserverExecutor } from "./hooks/TrustedDeclarativeHookExecutor.js";
export { HookRegistry } from "./hooks/HookRegistry.js";
export { RuntimeHookDispatcher } from "./hooks/RuntimeHookDispatcher.js";
export type {
  HookExecutorPort, HookExecutionInput, HookExecutionCleanupInput,
} from "./hooks/HookRuntimePorts.js";
