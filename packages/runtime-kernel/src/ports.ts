import type {
  EventId,
  ItemId,
  JsonRecord,
  ObservedDelegation,
  LifecycleEventType,
  Run,
  RunAttemptId,
  ToolCallItemContent,
  Turn,
  TurnDiffPayload,
  TurnWorkspaceSnapshot,
  ResumeWorkspaceSnapshotRef,
} from "@repo/platform-protocol";
import type { LifecycleEventStore } from "@repo/event-store";
import type { WorkspaceManifest } from "@repo/workspace-core";
import type {
  ApprovalResolution,
  WorkerToolApproval,
  AcceptedThreadInput,
  ProviderCallInput,
  ProviderStep,
  RuntimeContext,
  ToolAuthorizationResult,
  WorkerToolResult,
} from "./types.js";

export type ContextCompactionMode = "automatic" | "manual";

export interface ContextCompactionPort {
  /** A manual checkpoint can preserve an existing projection without replacing input. */
  compact(input: {
    run: Run;
    turn: Turn;
    context: RuntimeContext;
    mode: ContextCompactionMode;
    overflow?: boolean;
    signal?: AbortSignal;
  }): Promise<({
    preservedContextReference: string;
    summary: string;
  } & ({ context: RuntimeContext } | { unchanged: true })) | null>;
}

export interface ContextAssemblyPort {
  assemble(input: {
    previousContext?: RuntimeContext;
    run: Run;
    turn: Turn;
    workspace: WorkspaceManifest | null;
    toolResults?: readonly import("./types.js").ToolResult[];
    signal?: AbortSignal;
  }): Promise<RuntimeContext>;
}

const agentTools = new Set([
  "review_worker_edit", "spawn_agents", "spawn_agent", "list_agents", "send_message", "followup_task",
  "wait_agent", "interrupt_agent", "close_agent",
]);

export function isAgentTool(name: string) {
  return agentTools.has(name);
}

export interface ProviderPort {
  /** Fence background child operations before the parent leaves its execution loop. */
  stopAgents?(exit: { kind: "finalize" } | { kind: "provider_failed"; cause: unknown }): Promise<void>;
  generateNext(input: ProviderCallInput): Promise<ProviderStep>;
  /** Provider-only inference. Never dispatch this call to a workspace worker. */
  spawnAgents?(
    input: ProviderCallInput,
    call: ToolCallItemContent,
    observe: (event: ObservedDelegation) => Promise<void>,
  ): Promise<JsonRecord>;
  enqueueThreadInput?(input: AcceptedThreadInput): void;
  /** Live review slots that have not already been charged to an admitted batch. */
  reservedWorkerReviews?(): number;
  cancelQueuedWorkerReview?(id: string): boolean;
  /** The next step drains an admitted call without requesting a model. */
  hasQueuedToolCalls?(): boolean;
  /** Peek only at the very next admitted sibling. Never scan past another tool. */
  queuedFileReadPath?(): string | undefined;
  hasPendingThreadInputs?(): boolean;
  flushThreadInputs?(): Promise<boolean>;
}

export interface ToolAuthorizationPort {
  /** Live owner of this private checkout's permission generation. */
  workerPermissions?(): { revision: number; invalidated: AbortSignal } | undefined;
  authorize(input: {
    run: Run;
    itemId: ItemId;
    toolCall: ToolCallItemContent;
  }): Promise<ToolAuthorizationResult>;
}

export const PLAN_INSPECTION_TOOLS = Object.freeze(["read_file", "list_files", "glob", "grep"] as const);

export function isPlanInspectionTool(name: string): boolean {
  return PLAN_INSPECTION_TOOLS.some(id => id === name);
}

/** Host-owned scope for file reads in a pinned non-Git folder. */
export interface RuntimeFolderReadScope {
  readonly kind: "folder_read_only";
  readonly userId: Run["userId"];
  readonly workspaceId: Run["workspaceId"];
  readonly threadId: Run["threadId"];
  readonly runId: Run["id"];
  readonly turnId: Turn["id"];
  readonly runAttemptId: RunAttemptId;
  readonly workerId: Run["workerId"];
  readonly permissionProfileId: Run["permissionProfileId"];
}

export interface WorkerProtocolPort {
  /** Opt in only for non-streaming file reads on the same exclusive writer
   * lease, without worker-side approval, tool selection or mutation. */
  readonly leasedFileReads?: true;
  /** A hard backend restriction: all mutating and unclassified routes are unavailable. */
  readonly executionCapability?: "read_only" | "guarded_mutation";
  /** Resolves only after every workspace-mutating tool operation has stopped. */
  awaitQuiescence?(input: {
    readonly turnId: Turn["id"];
    readonly timeoutMs: number;
  }): Promise<boolean>;
  executeFolderTool?(input: {
    scope: RuntimeFolderReadScope;
    toolCall: ToolCallItemContent;
    signal?: AbortSignal;
  }): Promise<WorkerToolResult>;
  executeTool(input: {
    runId: Run["id"];
    runAttemptId: RunAttemptId;
    turnId: Turn["id"];
    workspace: WorkspaceManifest;
    toolCall: ToolCallItemContent;
    approval: WorkerToolApproval | null;
    signal?: AbortSignal;
    /** Only the kernel sets this. Verification needs the actual command exit. */
    awaitCommandExit?: boolean;
    /** Host-only routing identity. Never sourced from model arguments. */
    workerCheckout?: ObservedDelegation["delegationId"];
    /** Host-only, scoped to the exact frozen action and its original approval. */
    workerPolicy?: {
      current(): boolean;
      reauthorize(): Promise<boolean>;
      /** Hosted generation and checkout lineage, bound by the live session. */
      assertLease?(): Promise<void>;
    };
    /** Data only; runtime binds the active tool/attempt. UTF-8 admission is
     * limited to 16 KiB per delta and 64 KiB per tool; resolves after persistence. */
    onOutput?: (delta: string) => Promise<void>;
  }): Promise<WorkerToolResult>;
}

export interface ApprovalWaitPort {
  waitForDecision(input: {
    runId: Run["id"];
    runAttemptId: RunAttemptId;
    turnId: Turn["id"];
    request: Extract<
      WorkerToolResult,
      { kind: "approval_required" }
    >["request"];
    signal?: AbortSignal;
  }): Promise<ApprovalResolution>;
}

export interface RuntimeKernelClock {
  now(): string;
}

export type RuntimeHookAuditEventType = Extract<
  LifecycleEventType,
  | "hook.invocation.started"
  | "hook.invocation.completed"
  | "hook.invocation.failed"
  | "hook.invocation.timed_out"
  | "hook.invocation.cancelled"
>;

export interface RuntimeHookAuditAppender {
  appendHookAudit(
    eventType: RuntimeHookAuditEventType,
    payload: JsonRecord,
  ): Promise<void>;
}

export type RuntimeHookObservation =
  | { eventName: "PermissionRequest"; permissionRequestId: string; toolName: string }
  | { eventName: "PreToolUse"; toolCallId: string; toolName: string }
  | { eventName: "PostToolUse"; toolCallId: string; toolName: string;
      status: "completed" | "failed" | "declined" | "interrupted" }
  | { eventName: "PreCompact"; mode: ContextCompactionMode }
  | { eventName: "PostCompact"; mode: ContextCompactionMode; status: "completed" | "failed" }
  | { eventName: "Stop"; status: "completed" | "failed" | "interrupted";
      output: string; changedFiles: readonly string[] };

export interface RuntimeHookTriggerInput {
  readonly signal?: AbortSignal;
  readonly run: Run;
  readonly turn: Turn;
  readonly runAttemptId: RunAttemptId;
  readonly workspace: WorkspaceManifest;
  readonly triggerEventId: EventId;
  readonly auditAppender: RuntimeHookAuditAppender;
}

/**
 * Runtime owns trigger order and lifecycle truth. Implementations may execute
 * handlers and append sanitized audits, but cannot settle a turn or apply an
 * outcome.
 */
export interface RuntimeHookOrchestrationPort {
  runSessionStart(input: RuntimeHookTriggerInput): Promise<void>;
  runUserPromptSubmit(input: RuntimeHookTriggerInput): Promise<void>;
  observe?(input: RuntimeHookTriggerInput, event: RuntimeHookObservation): Promise<void>;
}

export type RuntimeLifecycleEventStore = LifecycleEventStore;

export interface RuntimeGitWorkspaceSnapshot {
  readonly runId: Run["id"];
  readonly filesystemRoot: string;
  readonly headSha: string;
  readonly treeId: string;
}

export interface RuntimeGitSnapshotPort {
  captureSnapshot(input: {
    readonly workspace: {
      readonly runId: Run["id"];
      readonly filesystemRoot: string;
    };
    readonly snapshotKey: string;
  }): Promise<RuntimeGitWorkspaceSnapshot>;
  /** Baseline capture for a fresh begin(), before this attempt can dispatch tools. */
  captureStartSnapshot?: RuntimeGitSnapshotPort["captureSnapshot"];
  captureResumeSnapshot?(input: {
    readonly workspace: {
      readonly runId: Run["id"];
      readonly filesystemRoot: string;
    };
    readonly terminal: RuntimeGitWorkspaceSnapshot;
  }): Promise<ResumeWorkspaceSnapshotRef>;
  getSnapshotDiff(input: {
    readonly workspace: {
      readonly runId: Run["id"];
      readonly filesystemRoot: string;
    };
    readonly start: RuntimeGitWorkspaceSnapshot;
    readonly terminal: RuntimeGitWorkspaceSnapshot;
  }): Promise<{
    readonly files: readonly RuntimeGitDiffFile[];
    readonly patch: string;
  }>;
}

export interface RuntimeGitDiffFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status:
    | "added"
    | "copied"
    | "deleted"
    | "modified"
    | "renamed"
    | "type_changed"
    | "unmerged"
    | "untracked";
  readonly additions: number;
  readonly deletions: number;
}

interface RuntimeArtifactOwnership {
  readonly createdBy: Run["userId"];
  readonly workspaceId: Run["workspaceId"];
  readonly threadId: Run["threadId"];
  readonly runId: Run["id"];
}

interface RuntimeArtifactAccess {
  readonly userId: Run["userId"];
  readonly workspaceId: Run["workspaceId"];
  readonly threadId: Run["threadId"];
  readonly runId: Run["id"];
}

export interface RuntimeTurnArtifactPort {
  putSnapshot(input: {
    readonly snapshot: TurnWorkspaceSnapshot;
    readonly ownership: RuntimeArtifactOwnership;
    readonly access: RuntimeArtifactAccess;
  }): Promise<unknown>;
  putTurnDiff(input: {
    readonly diff: TurnDiffPayload;
    readonly ownership: RuntimeArtifactOwnership;
    readonly access: RuntimeArtifactAccess;
  }): Promise<unknown>;
}
