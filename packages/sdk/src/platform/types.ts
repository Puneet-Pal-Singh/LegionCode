import { z } from "zod";
import type {
  InterruptTurnRequest,
  InterruptTurnResponse,
} from "./lifecycle-types.js";
import type {
  EnqueueThreadInputCommand,
  ListThreadInputsCommand,
  RemoveThreadInputCommand,
  ResumeTurnCommand,
  StartQueuedThreadInputCommand,
  SteerQueuedThreadInputCommand,
  SteerTurnCommand,
  UpdateThreadInputCommand,
} from "./conversation-input-types.js";
import {
  ApprovalDecisionSchema,
  ApprovalIdSchema,
  ArtifactMetadataSchema,
  EventCursorSchema,
  JsonRecordSchema,
  ModelIdSchema,
  PermissionProfileIdSchema,
  ProviderIdSchema,
  RunIdSchema,
  RunModeSchema,
  ThreadIdSchema,
  ThreadSchema,
  UserIdSchema,
  WorkerIdSchema,
  WorkspaceIdSchema,
  type ArtifactId,
  type ArtifactMetadata,
  type EventCursor,
  type LifecycleEvent,
  type Run,
  type RunEvent,
  type Thread,
  type ThreadInputCommand,
  type UserId,
  type TurnDiffPayload,
  type WorkspaceManifest,
  type CompactTurnRequest,
  type CompactTurnResponse,
  type ChatRequestBody,
  type HostedChatSubmissionResult,
} from "@repo/platform-protocol";
import type {
  FollowLifecycleRequest,
  GetTurnDiffRequest,
  ReplayLifecycleEventsRequest,
  ReplayLifecycleEventsResponse,
  StartTurnRequest,
  StartTurnResponse,
  SubmitLifecycleApprovalRequest,
  SubmitUserInputResponseRequest,
} from "./lifecycle-types.js";

const MAX_EVENT_REPLAY_LIMIT = 1_000;
const MAX_LIST_LIMIT = 200;
export const CreateThreadRequestSchema = z
  .object({
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema,
    title: z.string().min(1).max(300),
    metadata: JsonRecordSchema.optional(),
  })
  .strict();
export type CreateThreadRequest = z.infer<typeof CreateThreadRequestSchema>;

export const CreateRunRequestSchema = z
  .object({
    threadId: ThreadIdSchema,
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema,
    mode: RunModeSchema,
    providerId: ProviderIdSchema,
    modelId: ModelIdSchema,
    workerId: WorkerIdSchema,
    permissionProfileId: PermissionProfileIdSchema,
    input: JsonRecordSchema,
  })
  .strict();
export type CreateRunRequest = z.infer<typeof CreateRunRequestSchema>;

export const ListThreadsRequestSchema = z
  .object({
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema.optional(),
    afterCursor: EventCursorSchema.nullable().optional(),
    limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
  })
  .strict();
export type ListThreadsRequest = z.infer<typeof ListThreadsRequestSchema>;

export const ListThreadsResponseSchema = z
  .object({
    threads: z.array(ThreadSchema),
    nextCursor: EventCursorSchema.nullable(),
  })
  .strict();
export type ListThreadsResponse = z.infer<typeof ListThreadsResponseSchema>;

export const ReplayRunEventsRequestSchema = z
  .object({
    runId: RunIdSchema,
    afterCursor: EventCursorSchema.nullable().optional(),
    limit: z.number().int().min(1).max(MAX_EVENT_REPLAY_LIMIT).optional(),
  })
  .strict();
export type ReplayRunEventsRequest = z.infer<
  typeof ReplayRunEventsRequestSchema
>;

export const ListArtifactsRequestSchema = z
  .object({
    runId: RunIdSchema,
    afterCursor: EventCursorSchema.nullable().optional(),
    limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
  })
  .strict();
export type ListArtifactsRequest = z.infer<typeof ListArtifactsRequestSchema>;

export const ListArtifactsResponseSchema = z
  .object({
    artifacts: z.array(ArtifactMetadataSchema),
    nextCursor: EventCursorSchema.nullable(),
  })
  .strict();
export type ListArtifactsResponse = z.infer<typeof ListArtifactsResponseSchema>;

export const ReplayRunEventsResponseSchema = z
  .object({
    events: z.array(z.unknown()),
    nextCursor: EventCursorSchema.nullable(),
  })
  .strict();
export interface ReplayRunEventsResponse {
  events: readonly RunEvent[];
  nextCursor: EventCursor | null;
}

export const SubmitApprovalRequestSchema = z
  .object({
    runId: RunIdSchema,
    approvalId: ApprovalIdSchema,
    decision: ApprovalDecisionSchema,
    decidedBy: UserIdSchema.nullable(),
    reason: z.string().min(1).max(2_000).nullable(),
  })
  .strict();
export type SubmitApprovalRequest = z.infer<typeof SubmitApprovalRequestSchema>;

export interface PlatformClientOperationOptions {
  /** Opt into bounded waits on live tails when the server supports them. */
  waitForLifecycleChange?: boolean;
  signal?: AbortSignal;
  /** Selected hosted replay only. The observer stays local to this reader. */
  nativeReceiptReplay?: {
    readonly selection: NonNullable<ReplayLifecycleEventsRequest["receiptSelection"]>;
    readonly observe: (page: ReplayLifecycleEventsResponse) => void;
  };
  /** SDK-local replay/follow identity pin; never serialized into a request. */
  expectedLifecycleAttempt?: Readonly<Pick<LifecycleEvent, "threadId" | "runAttemptId">>;
  beforeSendHostedChatEnvelope?: (serializedEnvelope: string) => string;
  onChatSubmissionResponse?: (acknowledgement: HostedChatSubmissionResult & {
    httpStatus: number;
  }) => void;
  onLifecycleRecovery?: (recovery: import("@repo/platform-protocol").NativeExecutionRecoveryProjection) => void;
  onLifecycleContinuationStatus?: (
    status: "replaying" | "following" | "reconnecting",
  ) => void;
}

export interface PlatformClientTransport {
  submitHostedChat(
    request: ChatRequestBody,
    options?: PlatformClientOperationOptions,
  ): Promise<HostedChatSubmissionResult & { httpStatus: number }>;
  createThread(
    request: CreateThreadRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  createRun(
    request: CreateRunRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  startTurn(
    request: StartTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  getThread(
    threadId: Thread["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  listThreads(
    request: ListThreadsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  getRun(
    runId: Run["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  replayRunEvents(
    request: ReplayRunEventsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  replayLifecycleEvents(
    request: ReplayLifecycleEventsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  interruptTurn(
    request: InterruptTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  compactTurn(
    request: CompactTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  submitApproval(
    request: SubmitApprovalRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  submitLifecycleApproval(
    request: SubmitLifecycleApprovalRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  submitUserInputResponse(
    request: SubmitUserInputResponseRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  getTurnDiff(
    request: GetTurnDiffRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  getArtifact(
    artifactId: ArtifactId,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  listArtifacts(
    request: ListArtifactsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  getWorkspaceManifest(
    runId: Run["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
  threadInputCommand(
    request: ThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<unknown>;
}

export interface PlatformClient {
  submitHostedChat(
    request: ChatRequestBody,
    options?: PlatformClientOperationOptions,
  ): Promise<HostedChatSubmissionResult & { httpStatus: number }>;
  createThread(
    request: CreateThreadRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<Thread>;
  createRun(
    request: CreateRunRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<Run>;
  startTurn(
    request: StartTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<StartTurnResponse>;
  getThread(
    threadId: Thread["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<Thread>;
  listThreads(
    request: ListThreadsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<ListThreadsResponse>;
  getRun(
    runId: Run["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<Run>;
  followTurnLifecycle(
    request: FollowLifecycleRequest,
    options?: PlatformClientOperationOptions,
  ): AsyncIterable<LifecycleEvent>;
  replayRunEvents(
    request: ReplayRunEventsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<ReplayRunEventsResponse>;
  replayLifecycleEvents(
    request: ReplayLifecycleEventsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<ReplayLifecycleEventsResponse>;
  interruptTurn(
    request: InterruptTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<InterruptTurnResponse>;
  compactTurn(
    request: CompactTurnRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<CompactTurnResponse>;
  submitApproval(
    request: SubmitApprovalRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<RunEvent>;
  submitLifecycleApproval(
    request: SubmitLifecycleApprovalRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<LifecycleEvent>;
  submitUserInputResponse(
    request: SubmitUserInputResponseRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<LifecycleEvent>;
  getTurnDiff(
    request: GetTurnDiffRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<TurnDiffPayload | null>;
  getArtifact(
    artifactId: ArtifactId,
    options?: PlatformClientOperationOptions,
  ): Promise<ArtifactMetadata>;
  listArtifacts(
    request: ListArtifactsRequest,
    options?: PlatformClientOperationOptions,
  ): Promise<ListArtifactsResponse>;
  getWorkspaceManifest(
    runId: Run["id"],
    options?: PlatformClientOperationOptions,
  ): Promise<WorkspaceManifest>;
  resumeTurn(
    request: ResumeTurnCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ResumeTurnReceipt>;
  steerTurn(
    request: SteerTurnCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
  enqueueThreadInput(
    request: EnqueueThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
  listThreadInputs(
    request: ListThreadInputsCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputQueueSnapshot>;
  updateThreadInput(
    request: UpdateThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
  removeThreadInput(
    request: RemoveThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
  steerQueuedThreadInput(
    request: SteerQueuedThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
  startQueuedThreadInput(
    request: StartQueuedThreadInputCommand,
    options?: PlatformClientOperationOptions,
  ): Promise<import("@repo/platform-protocol").ThreadInputReceipt>;
}

export type PlatformClientUserId = UserId;
