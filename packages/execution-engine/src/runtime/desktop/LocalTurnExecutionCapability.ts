import type { CoreTool } from "ai";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import type { ChatRunMode, LocalTurnConfigurationOptions, ProtocolError } from "@repo/platform-protocol";
import type {
  RuntimeGitSnapshotPort,
  RuntimeTurnArtifactPort,
  WorkerProtocolPort,
  ToolAuthorizationPort,
} from "@repo/runtime-kernel";
import type { ToolBackendCapability } from "../tools/CodingToolRegistry.js";
import type { LocalTurnAttemptIdentity } from "./LocalReadOnlyTurnExecutor.js";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";

/** Consumer port of the host's exclusive mutation lease, never a second lease owner. */
export interface LocalMutationLease {
  readonly attempt: LocalTurnAttemptIdentity;
  readonly signal: AbortSignal;
  /** Active grant generation and writer fence; used only to authorize new tools. */
  assertCurrent(): void | Promise<void>;
  /** Retained same-attempt writer fence and held root, valid through settlement after revoke.
   * Must reject after release or authority loss; must not consult the revoked UI grant.
   * This does not authorize tool execution or acquire another lease.
   */
  assertSettlementCurrent(): void | Promise<void>;
}

export type LocalQuiescentWorker = WorkerProtocolPort &
  Required<Pick<WorkerProtocolPort, "awaitQuiescence">>;

export interface LocalCapturedDelegation {
  readonly remember: (input: Parameters<import("./NativeFilesystemBridge.js").NativeFilesystemBridge["readWindow"]>[0],
    window: Awaited<ReturnType<import("./NativeFilesystemBridge.js").NativeFilesystemBridge["readWindow"]>>) => void;
  readonly execute: WorkerProtocolPort["executeTool"];
}

export interface LocalCapturedExecutionPorts {
  readonly supportsDelegation?: boolean;
  readonly worker: LocalQuiescentWorker;
  /** Prove the original producers are pristine for the fresh baseline and
   * return the active authority signal to check at invocation. */
  readonly proveStartCapture?: (
    attempt: LocalTurnAttemptIdentity,
  ) => Promise<AbortSignal | null>;
  readonly gitSnapshots: RuntimeGitSnapshotPort;
  readonly turnArtifacts: RuntimeTurnArtifactPort;
  readonly mutationLease: LocalMutationLease;
  readonly mcpCatalogFailure?: ProtocolError;
  readonly availableToolIds: readonly string[];
  readonly backendCapabilities: readonly ToolBackendCapability[];
  /** Canonical registry-produced definitions after backend capability filtering. */
  readonly tools: Readonly<Record<string, CoreTool>>;
}

export type LocalTurnExecutionCapability<
  TBinding extends LocalReadOnlyWorkspaceBinding,
> =
  | { readonly artifactCapture: "omitted_read_only" }
  | {
      readonly artifactCapture: "required";
      /** Description from the concrete backend, never inferred from artifact capture. */
      readonly commandExecution?: NonNullable<LocalTurnConfigurationOptions["commandExecution"]>[ChatRunMode];
      /** Present on a reserved capability only. Check its original unused writer. */
      readonly proveUnusedReservation?: (admission: TurnAdmission, binding: TBinding) => Promise<boolean>;
      readonly createExecutionPorts: (
        admission: TurnAdmission,
        binding: TBinding,
        signal: AbortSignal,
        /** Same immutable per-attempt policy owner also supplied to RuntimeKernel. */
        toolAuthorization: ToolAuthorizationPort,
        delegation?: LocalCapturedDelegation,
      ) => Promise<LocalCapturedExecutionPorts>;
    };
