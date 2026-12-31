import type {
  ApprovalDecision,
  ApprovalGrantScope,
  ApprovalRequestedPayload,
  ArtifactMetadata,
  ContextBudgetSnapshot,
  ItemId,
  JsonRecord,
  ObservedDelegation,
  ProtocolError,
  Run,
  RunAttemptId,
  ToolCallItemContent,
  ToolCallBatchId,
  Turn,
  TurnId,
  UserId,
  UserInputRequest,
  UsageCostSnapshot,
} from "@repo/platform-protocol";
import type { CoreMessage } from "ai";
import type { WorkspaceManifest } from "@repo/workspace-core";

export interface RuntimeContext {
  readonly instructions: string;
  readonly metadata: JsonRecord;
  readonly budgetSnapshot?: ContextBudgetSnapshot;
  readonly usage?: UsageCostSnapshot;
}

export interface ToolResult {
  readonly toolCallId: ToolCallItemContent["toolCallId"];
  readonly output: JsonRecord;
  readonly failure?: ProtocolError;
}

export type ToolAuthorizationErrorCode =
  | "tool_not_registered"
  | "invalid_tool_input"
  | "tool_policy_denied";

export type ToolAuthorizationResult =
  | {
      readonly status: "authorized";
      readonly toolCall: ToolCallItemContent;
    }
  | {
      readonly status: "approval_required";
      readonly toolCall: ToolCallItemContent;
      readonly request: ApprovalRequestedPayload;
    }
  | {
      readonly status: "rejected";
      readonly code: ToolAuthorizationErrorCode;
      readonly reason: string;
    };

export type ProviderStep =
  | {
      readonly kind: "complete";
      readonly itemId: ItemId;
      readonly output: string;
      /** Provider-designated safe summary only; private reasoning must not be set here. */
      readonly reasoning?: {
        readonly text: string;
        readonly displaySafe: boolean;
      };
      readonly usage?: UsageCostSnapshot;
    }
  | {
      readonly kind: "tool_call";
      readonly itemId: ItemId;
      readonly content: ToolCallItemContent;
      readonly userInput?: UserInputRequest;
      readonly callBatchId?: ToolCallBatchId;
      readonly commentary?: string;
      /** Provider-designated safe summary only; private reasoning must not be set here. */
      readonly reasoning?: {
        readonly text: string;
        readonly displaySafe: boolean;
      };
      readonly usage?: UsageCostSnapshot;
    };

export type WorkerToolResult =
  | {
      readonly kind: "completed";
      readonly output: JsonRecord;
      readonly events?: readonly WorkerToolRuntimeEvent[];
    }
  | {
      readonly kind: "failed";
      readonly failure: ProtocolError;
      readonly disposition: "recoverable" | "terminal";
    }
  | {
      readonly kind: "cancelled";
      readonly reason: string;
    }
  | {
      readonly kind: "approval_required";
      readonly request: ApprovalRequestedPayload;
    };

export type WorkerToolRuntimeEvent =
  | {
      readonly type: "tool_output_delta";
      readonly delta: string;
    }
  | {
      readonly type: "artifact_created";
      readonly artifact: ArtifactMetadata;
    };

export interface ApprovalResolution {
  /** Returned by a live worker review. Never included in a lifecycle receipt. */
  readonly workerReviewId?: string;
  readonly decision: ApprovalDecision;
  readonly decidedBy: UserId | null;
  readonly reason: string | null;
  /** The request expired without a user decision; decision remains denied for protocol compatibility. */
  readonly timedOut?: boolean;
  readonly grantScope?: ApprovalGrantScope;
}

/** Only the kernel pairs a settled decision with the request it dispatched. */
export interface WorkerToolApproval extends ApprovalResolution {
  readonly runId: Run["id"];
  readonly turnId: TurnId;
  readonly runAttemptId: RunAttemptId;
  readonly toolCallId: ToolCallItemContent["toolCallId"];
  readonly requestMetadata: Readonly<ApprovalRequestedPayload["metadata"]>;
}

export interface StartTurnInput {
  readonly run: Run;
  readonly turn: Turn;
  readonly runAttemptId: RunAttemptId;
  readonly continuationOfTurnId?: TurnId;
  readonly originalPromptId?: string;
  /** Frozen by the existing admission owner; omission preserves native execution. */
  readonly execution?: { readonly kind: "native" } | {
    readonly kind: "delegated";
    readonly recovery?: "same_attempt";
    readonly selection: import("@repo/platform-protocol").HarnessSelection;
    readonly leaseId: import("@repo/platform-protocol").LeaseId;
    readonly prompt: string;
    readonly resumeSession: import("@repo/worker-protocol").HarnessSession | null;
  };
}

export interface StartTurnResult {
  readonly status: "completed";
  readonly output: string;
  readonly toolCallCount: number;
  readonly workspace: WorkspaceManifest | null;
}

export interface ProviderCallInput {
  readonly workerDelivery?: import("@repo/event-store").WorkerDelivery;
  readonly onLocalWorkerMessage?: (receipt: Pick<ObservedDelegation, "delegationId" | "title"> &
    { childTurnId: TurnId } & (
      | { messageTarget: NonNullable<ObservedDelegation["messageTarget"]>; messagesApplied?: never }
      | { messagesApplied: number; messageTarget?: never }
    )) => Promise<void>;
  /** Recheck after asynchronous admission before starting background work. */
  readonly steeringPending?: () => boolean;
  /** Build workers may request scoped edits and parent-selected verification through normal tool policy. */
  readonly executeWorkerAction?: (call: ToolCallItemContent, signal: AbortSignal, owner: ObservedDelegation,
    options?: {
      reservedToolCalls?: number;
      assertLease?: () => Promise<void>;
      onShellOutput?: (output: string) => void;
      observe?: (event: ObservedDelegation) => Promise<void>;
    }) => Promise<boolean>;
  /** A distinct inference completed inside this step, before its final call. */
  readonly onIntermediateUsage?: (usage: UsageCostSnapshot) => Promise<void>;
  /** Read live, since a private action can finish inside generateNext. */
  readonly hasPrivateWorkerContext?: () => boolean;
  /** A provider can still choose a tool after sending visible prose. */
  readonly onVisibleDelta?: (delta: string) => Promise<void>;
  readonly discardPreview?: () => Promise<void>;
  readonly run: Run;
  readonly runAttemptId: RunAttemptId;
  readonly turn: Turn;
  readonly workspace: WorkspaceManifest | null;
  readonly context: RuntimeContext;
  readonly toolResults: readonly ToolResult[];
  readonly onThreadInputsApplied?: (
    inputs: readonly AppliedThreadInput[],
  ) => Promise<void>;
  /** Rebuilds shared context after accepted inputs are staged at a model boundary. */
  readonly refreshContext?: () => Promise<RuntimeContext>;
  readonly signal?: AbortSignal;
}

export interface AcceptedThreadInput {
  readonly inputId: string;
  readonly acceptedSequence: number;
  readonly message: CoreMessage;
}

export interface AppliedThreadInput {
  readonly inputId: string;
  readonly acceptedSequence: number;
  readonly modelStep: number;
  readonly contextRevision: number;
}
