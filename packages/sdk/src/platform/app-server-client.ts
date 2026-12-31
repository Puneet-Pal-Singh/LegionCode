import {
  PrivateChatRequestSchema, PrivateChatResultSchema, type PrivateChatRequest, type PrivateChatResult,
} from "@repo/platform-protocol";
import { DeviceSlotReceiptSchema, CloseDeviceSlotSchema, type CloseDeviceSlot, PrivateReviewResultSchema, type PrivateReviewRequest, type PrivateReviewResult } from "@repo/platform-protocol";
import { PersonalSkillRequest, PersonalSkillResult } from "@repo/platform-protocol/skills";
import { LocalSubagentLifecycleEventsParamsSchema, LocalSubagentLifecycleEventChunkParamsSchema,
  type LocalSubagentLifecycleEventsParams, type LocalSubagentLifecycleEventChunkParams } from "@legioncode/app-server/protocol";
import type { ReadLifecycleEventChunkRequest, ReadLifecycleEventChunkResponse } from "@repo/platform-protocol";
import { LocalSubagentGraphParamsSchema, LocalSubagentRequestsParamsSchema, type LocalSubagentGraphParams, type LocalSubagentGraphResult, type LocalSubagentRequestsParams, type LocalSubagentRequestsResult } from "@legioncode/app-server/protocol";
import type { LocalWorkspaceGitComparisonRefsResult } from "@legioncode/app-server/protocol";
import { HarnessConnectionsListRequestSchema, HarnessSetupRequestSchema, HarnessStatusRequestSchema, HarnessModelsRequestSchema, HarnessSelectionReadRequestSchema, HarnessSelectRequestSchema,
  type HarnessConnectionsListRequest, type HarnessConnectionsListResponse,
  type HarnessSetupRequest, type HarnessSetupResponse, type HarnessStatusRequest, type HarnessStatusResponse, type HarnessModelsRequest, type HarnessModelsResponse, type HarnessSelectionReadRequest, type HarnessSelectionResponse, type HarnessSelectRequest } from "@repo/platform-protocol";
import { HarnessGenerateRequestSchema, type HarnessGenerateRequest, type HarnessGenerateResponse } from "@repo/platform-protocol";
import { HarnessOpenCodeGoQuotaRequestSchema, type HarnessOpenCodeGoQuotaRequest, type HarnessOpenCodeGoQuotaResponse } from "@repo/platform-protocol";
import { InspectionParamsSchema, CheckoutListFilesParamsSchema, CheckoutReadParamsSchema } from "@legioncode/app-server/protocol";
import type { ReviewedHandoffResult, SidebarResult, CheckoutListFilesResult, CheckoutReadFileResult } from "@legioncode/app-server/protocol";
import type { BYOKPreference, BYOKPreferencesUpdateRequest, BYOKResolution, BYOKResolveRequest } from "@repo/shared-types";
import type { DiffContent, GitBranchMutationResult, GitMutationErrorCode, GitMutationErrorMetadata, GitPullRequestMutationResult, GitPushMutationResult, GitStatusResponse } from "@repo/shared-types";
import type { BYOKCredential, BYOKCredentialConnectRequest, BYOKCredentialUpdateRequest, BYOKCredentialValidateRequest, BYOKCredentialValidateResponse } from "@repo/shared-types";
import {
  localChildThreadId, type LocalChildRequest,
  LocalWorkspaceListFilesParamsSchema,
  LocalSkillsParamsSchema, type LocalSkillsParams, type LocalSkillsResult,
  LocalWorkspaceFileMentionsParamsSchema,
  type LocalWorkspaceFileMentionsParams,
  type LocalWorkspaceFileMentionsResult,
  ChatImageReadParamsSchema,
  type ChatImageReadParams,
  type ChatImageReadResult,
  LocalProviderPreferenceScopeSchema,
  type LocalProviderPreferenceScope,
  LocalWorkspaceReadFileParamsSchema,
  type LocalWorkspaceListFilesParams,
  type LocalWorkspaceListFilesResult,
  type LocalWorkspaceReadFileParams,
  type LocalWorkspaceWorktreesParams,
  type LocalWorkspaceWorktreesResult,
  LocalTurnStartParamsSchema,
  LocalTurnInterruptParamsSchema,
  type LocalTurnStartParams,
  type LocalTurnInterruptParams,
  type LocalThreadHistoryParams,
  type LocalThreadHistoryResult,
  HostedSavedCommitRequestSchema,
  HostedSavedCommitTargetRequestSchema,
  HostedWorkspaceDraftRequestSchema,
  HostedSavedPublicationRequestSchema,
  HostedSavedCommitRecoveryRequestSchema,
  HostedRecoveredSavedPublicationRequestSchema,
  type HostedSavedCommitRecoveryRequest,
  type HostedSavedCommitRecoveryResult,
  type HostedRecoveredSavedPublicationRequest,
  type HostedWorkspaceDraftRequest,
  type HostedSavedPublicationRequest,
  type HostedSavedPublicationResult,
  type HostedSavedCommitRequest,
  type HostedSavedCommitTargetRequest,
  type HostedSavedCommitResult,
  type HostedSavedCommitTarget,
  APP_SERVER_PROTOCOL_VERSION,
  AppServerRequestSchema,
  AppServerResponseSchema,
  AppServerResultSchemas,
  type AppServerMethod,
  type AppServerRequest,
  type AppServerFailureResponse,
  type WorkerRepliesRequest, type WorkerRepliesResponse, type LocalWorkerRepliesRequest, type LocalWorkerRepliesResponse,
} from "@legioncode/app-server/protocol";
import {
  type TurnAdmission,
  HostedWorkspaceConfigurationReadRequestSchema, HostedWorkspaceConfigurationUpdateRequestSchema,
  type HostedWorkspaceConfiguration, type HostedWorkspaceConfigurationReadRequest, type HostedWorkspaceConfigurationUpdateRequest,
  type HostedWorkspaceListResponse, type HostedWorkspaceSelection, type HostedWorkspaceSelectRequest,
  type RepositoryBranchesRequest, type RepositoryBranchesResponse,
  type RepositoryContentsRequest, type RepositoryContentsResult,
  type RepositoryListRequest, type RepositoryListResponse,
  type RepositoryTreeRequest, type RepositoryTreeResponse,
  type HostedSession,
  type HostedSessionCreateRequest,
  type HostedSessionReadReceipt,
  type HostedSessionActivityReviewResponse,
  type HostedSessionWorkspaceContext,
  type HostedSessionPullRequestsResponse,
  type ConversationHistoryRequest,
  type ConversationHistoryResponse,
  type CodeArtifactContentRequest,
  type CodeArtifactContentResponse,
  TurnIdSchema,
  ThreadIdSchema,
  RunIdSchema,
  ProviderIdSchema,
  type LocalWorkspaceGrant,
  type LocalWorkspaceProjectsResponse,
  type WorkspaceId,
  type AppServerInitializeResponse,
  type ProviderId,
  type Thread,
  type TurnScopeBootstrap,
  type TurnScopeReadQuery,
  InterruptTurnRequestSchema,
  type InterruptTurnRequest,
  type InterruptTurnResponse,
  ReplayLifecycleEventsRequestSchema,
  LifecycleEventBytesRequiredMetadataSchema,
  LIFECYCLE_EVENT_BYTE_READ_REQUIRED,
  type ReplayLifecycleEventsRequest,
  type ReplayLifecycleEventsResponse,
  type GetTurnDiffRequest,
  type GetTurnDiffResponse,
  CommitTurnArtifactRequestSchema,
  CommitTurnArtifactResponseSchema,
  type CommitTurnArtifactRequest,
  type CommitTurnArtifactResponse,
  ReadTurnArtifactCommitRequestSchema,
  ReadTurnArtifactCommitResponseSchema,
  type ReadTurnArtifactCommitRequest,
  type ReadTurnArtifactCommitResponse,
  WorkerApprovalScopeSchema, type WorkerApprovalScope, type WorkerApprovalReview,
  type SubmitLifecycleApprovalRequest,
  type SubmitUserInputResponseRequest,
  type InterruptSubagentParams,
  type InterruptSubagentResult,
  type MessageSubagentParams,
  type MessageSubagentResult,
  type TurnPermissionsParams,
  type CompactTurnRequest,
  type TurnPermissionsResult,
  type CompactTurnResponse,
  type LifecycleEvent,
  type ResumeTurnReceipt,
  type ThreadInputCommand,
  type ThreadInputQueueSnapshot,
  type ThreadInputReceipt,
  type ChatRequestBody,
  type HostedChatSubmissionResult,
} from "@repo/platform-protocol";
import type {
  BYOKDiscoveredProviderModelsResponse,
  BYOKDiscoveredProviderModelsQuery,
  BYOKDiscoveredProviderModelsRefreshResponse,
  ProviderRegistryEntry,
} from "@repo/shared-types";
import type {
  EditArtifactDiffResponse,
  EditArtifactIdentity,
  PromptArtifactReviewSource,
} from "@repo/shared-types";
import { z } from "zod";
import { ConversationScopeHttpError } from "./conversation-scope-error.js";
import { LifecycleEventBytesError, readLifecycleEventBytes } from "./lifecycle-event-bytes.js";

export type { AppServerRequest } from "@legioncode/app-server/protocol";

export type AppServerTransport = {
  request(envelope: AppServerRequest, serializedEnvelope?: string, signal?: AbortSignal): Promise<unknown>;
  requestWithMetadata?(
    envelope: AppServerRequest,
    serializedEnvelope?: string,
    onResponse?: (metadata: { status: number; headers: Headers }) => void,
    beforeSend?: (serializedEnvelope: string) => string,
  ): Promise<{ payload: unknown; metadata: { status: number; headers: Headers } }>;
};

export type HostedChatSubmissionAcknowledgement = HostedChatSubmissionResult & {
  httpStatus: number;
};

export type AppServerClientOptions = {
  clientId: string;
  clientVersion: string;
  transport: AppServerTransport;
};

export type WorkspaceGrantSource =
  | { selectionToken: string }
  | { path: string };

export type ProviderSelection = {
  providerId: ProviderId;
  modelId: string;
};

export type ArtifactReviewLookupResult = {
  source: PromptArtifactReviewSource | null;
  status: 200 | 204;
};

export class AppServerClientError extends Error {
  constructor(
    public readonly code:
      | "transport"
      | "invalid_response"
      | "server_error",
    message: string,
    public readonly method?: AppServerMethod,
    public readonly serverCode?: string,
    public readonly serverError?: AppServerFailureResponse["error"],
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "AppServerClientError";
  }
}

export class GitMutationError extends Error {
  constructor(
    message: string,
    public readonly code?: GitMutationErrorCode,
    public readonly metadata?: GitMutationErrorMetadata,
  ) {
    super(message);
    this.name = "GitMutationError";
  }
}

const GitMutationErrorCodeSchema = z.enum([
  "COMMIT_IDENTITY_REQUIRED",
  "COMMIT_IDENTITY_INCOMPLETE",
  "COMMIT_IDENTITY_WRITE_FAILED",
  "BRANCH_CREATION_FAILED",
  "PUSH_FAILED",
  "PR_CREATION_FAILED",
]);
const GitMutationMetadataSchema = z.object({
  commitIdentity: z.union([
    z.object({
      state: z.literal("ready"),
      identity: z.object({
        authorName: z.string(), authorEmail: z.string(),
        source: z.enum(["workspace_git_config", "github_profile", "user_input"]),
        verified: z.boolean(),
      }).strict(),
    }).strict(),
    z.object({
      state: z.literal("requires_input"),
      reason: z.enum(["missing_identity", "missing_name", "missing_email"]),
      suggestedAuthorName: z.string(),
      suggestedAuthorEmail: z.string(),
    }).strict(),
  ]).optional(),
}).strict();

export type AppServerClient = {
  listHarnessConnections?(params: HarnessConnectionsListRequest): Promise<HarnessConnectionsListResponse>;
  checkOpenCodeGoQuota?(params: HarnessOpenCodeGoQuotaRequest, signal?: AbortSignal): Promise<HarnessOpenCodeGoQuotaResponse>;
  setupHarness(params: HarnessSetupRequest): Promise<HarnessSetupResponse>;
  getHarnessStatus(params: HarnessStatusRequest): Promise<HarnessStatusResponse>;
  generateHarnessText?(params: HarnessGenerateRequest, signal?: AbortSignal): Promise<HarnessGenerateResponse>;
  getHarnessModels(params: HarnessModelsRequest): Promise<HarnessModelsResponse>;
  readHarnessSelection(params: HarnessSelectionReadRequest): Promise<HarnessSelectionResponse>;
  selectHarness(params: HarnessSelectRequest): Promise<HarnessSelectionResponse>;
  startTurn(params: LocalTurnStartParams): Promise<TurnAdmission>;
  getTurn(turnId: string, signal?: AbortSignal): Promise<TurnAdmission>;
  /** latest:true reads a chronological tail with server-measured hasEarlier.
   * limit is a row maximum; use actual nextCursor, never row count, to continue. */
  getThreadHistoryPage(params: LocalThreadHistoryParams, signal?: AbortSignal): Promise<LocalThreadHistoryResult>;
  interruptLocalTurn(params: LocalTurnInterruptParams): Promise<InterruptTurnResponse>;
  initialize(
    requestedCapabilities?: readonly string[],
  ): Promise<AppServerInitializeResponse>;
  sidebarPreferences(params: Extract<AppServerRequest, { method: "sidebar/preferences" }>["params"]): Promise<SidebarResult>;
  reviewedHandoffs(params: Extract<AppServerRequest, { method: "handoff/reviewed" }>["params"]): Promise<ReviewedHandoffResult>;
  listSessions(params?: { includeActivity?: boolean }): Promise<HostedSession[]>;
  listArchivedSessions(): Promise<HostedSession[]>;
  getSessionWorkspaceContext(sessionId: string, runId?: string, signal?: AbortSignal): Promise<HostedSessionWorkspaceContext>;
  getSessionPullRequests(sessionId: string, signal?: AbortSignal): Promise<HostedSessionPullRequestsResponse>;
  setSessionActivityReview(
    sessionId: string,
    terminalTurnId: string,
    settled: boolean,
  ): Promise<HostedSessionActivityReviewResponse>;
  acknowledgeSessionReadReceipt(sessionId: string, terminalTurnId: string): Promise<HostedSessionReadReceipt>;
  createSession(params: HostedSessionCreateRequest): Promise<HostedSession>;
  renameSession(sessionId: string, title: string): Promise<HostedSession>;
  pinSession(sessionId: string): Promise<HostedSession>;
  unpinSession(sessionId: string): Promise<HostedSession>;
  archiveSession(sessionId: string): Promise<HostedSession>;
  unarchiveSession(sessionId: string): Promise<HostedSession>;
  deleteArchivedSession(sessionId: string): Promise<void>;
  getConversationHistoryPage(params: ConversationHistoryRequest, signal?: AbortSignal): Promise<ConversationHistoryResponse>;
  reserveTurnScope(params: Extract<AppServerRequest, { method: "turn/reserve" }>['params']): Promise<TurnScopeBootstrap>;
  submitHostedChat(
    params: ChatRequestBody,
    beforeSend: (serializedEnvelope: string) => string,
    onResponse?: (acknowledgement: HostedChatSubmissionAcknowledgement) => void,
  ): Promise<HostedChatSubmissionAcknowledgement>;
  getTurnScope(params: TurnScopeReadQuery, signal?: AbortSignal): Promise<TurnScopeBootstrap | null>;
  interruptTurn(params: InterruptTurnRequest): Promise<InterruptTurnResponse>;
  resumeTurn(params: Extract<ThreadInputCommand, { operation: "turn.resume" }>): Promise<ResumeTurnReceipt>;
  steerTurn(params: Extract<ThreadInputCommand, { operation: "turn.steer" }>): Promise<ThreadInputReceipt>;
  enqueueThreadInput(params: Extract<ThreadInputCommand, { operation: "thread.input.enqueue" }>): Promise<ThreadInputReceipt>;
  listThreadInputs(params: Extract<ThreadInputCommand, { operation: "thread.input.list" }>, options?: { readonly signal?: AbortSignal }): Promise<ThreadInputQueueSnapshot>;
  updateThreadInput(params: Extract<ThreadInputCommand, { operation: "thread.input.update" }>): Promise<ThreadInputReceipt>;
  removeThreadInput(params: Extract<ThreadInputCommand, { operation: "thread.input.remove" }>): Promise<ThreadInputReceipt>;
  steerQueuedThreadInput(params: Extract<ThreadInputCommand, { operation: "thread.input.steer" }>): Promise<ThreadInputReceipt>;
  startQueuedThreadInput(params: Extract<ThreadInputCommand, { operation: "thread.input.start" }>): Promise<ThreadInputReceipt>;
  readLocalSubagentGraph(params: LocalSubagentGraphParams): Promise<LocalSubagentGraphResult>;
  readLocalSubagentRequests(params: LocalSubagentRequestsParams): Promise<LocalSubagentRequestsResult>;
  replayLocalSubagentLifecycleEvents(params: LocalSubagentLifecycleEventsParams, options?: { readonly signal?: AbortSignal }): Promise<ReplayLifecycleEventsResponse>;
  readLocalSubagentLifecycleEventChunk(params: LocalSubagentLifecycleEventChunkParams, options?: { readonly signal?: AbortSignal }): Promise<ReadLifecycleEventChunkResponse>;
  replayLifecycleEvents(params: ReplayLifecycleEventsRequest, options?: { readonly signal?: AbortSignal }): Promise<ReplayLifecycleEventsResponse>;
  getTurnDiff(params: GetTurnDiffRequest): Promise<GetTurnDiffResponse>;
  closeDeviceSlot(params: CloseDeviceSlot, signal?: AbortSignal): Promise<boolean>;
  /** Consumes the live effect once. Retry delivery with the saved answer and token, never another claim. */
  claimChat(params: PrivateChatRequest, signal?: AbortSignal): Promise<PrivateChatResult>;
  cloudReview(params: PrivateReviewRequest, signal?: AbortSignal): Promise<PrivateReviewResult>;
  submitUserInputResponse(params: SubmitUserInputResponseRequest): Promise<LifecycleEvent>;
  readWorkerApproval(scope: WorkerApprovalScope, signal?: AbortSignal): Promise<WorkerApprovalReview>;
  submitLifecycleApproval(params: SubmitLifecycleApprovalRequest): Promise<LifecycleEvent>;
  readLocalWorkerReplies(params: LocalWorkerRepliesRequest, signal?: AbortSignal): Promise<LocalWorkerRepliesResponse>;
  readWorkerReplies(params: WorkerRepliesRequest, signal?: AbortSignal): Promise<WorkerRepliesResponse>;
  messageSubagent(params: MessageSubagentParams): Promise<MessageSubagentResult>;
  interruptSubagent(params: InterruptSubagentParams): Promise<InterruptSubagentResult>;
  turnPermissions(params: TurnPermissionsParams): Promise<TurnPermissionsResult>;
  compactTurn(params: CompactTurnRequest): Promise<CompactTurnResponse>;
  getLatestEditArtifactReviewSource(params: { runId: string; sessionId?: string; identity: EditArtifactIdentity }): Promise<ArtifactReviewLookupResult>;
  getEditArtifactReviewSourceByMessage(params: { runId: string; assistantMessageId: string; identity: EditArtifactIdentity }): Promise<ArtifactReviewLookupResult>;
  getEditArtifactDiff(params: { artifactId: string; path: string; identity: EditArtifactIdentity }): Promise<EditArtifactDiffResponse>;
  inspectCheckout(params: z.input<typeof InspectionParamsSchema>): Promise<import("@repo/platform-protocol").CloudInspectionResult>;
  listCheckoutFiles(params: z.input<typeof CheckoutListFilesParamsSchema>): Promise<CheckoutListFilesResult>;
  readCheckoutFile(params: z.input<typeof CheckoutReadParamsSchema>): Promise<CheckoutReadFileResult>;
  listGitComparisonRefs(params: Extract<AppServerRequest, { method: "git/comparisonRefs" }>["params"]):
    Promise<LocalWorkspaceGitComparisonRefsResult>;
  getGitStatus(params: Extract<AppServerRequest, { method: "git/status" }>['params'], signal?: AbortSignal): Promise<GitStatusResponse>;
  getGitDiff(params: Extract<AppServerRequest, { method: "git/diff" }>['params'], signal?: AbortSignal): Promise<DiffContent>;
  stageGitFiles(params: Extract<AppServerRequest, { method: "git/stage" }>['params']): Promise<{ success: true }>;
  commitTurnArtifact(params: CommitTurnArtifactRequest): Promise<CommitTurnArtifactResponse>;
  getHostedSavedCommitTarget?(params: HostedSavedCommitTargetRequest): Promise<HostedSavedCommitTarget>;
  commitHostedSavedArtifact?(params: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
  lookupHostedSavedCommit?(params: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
  publishHostedWorkspaceDraft?(params: HostedWorkspaceDraftRequest): Promise<HostedSavedPublicationResult>;
  publishHostedSavedArtifact?(params: HostedSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
  recoverHostedSavedCommit?(params: HostedSavedCommitRecoveryRequest): Promise<HostedSavedCommitRecoveryResult>;
  publishRecoveredHostedSavedArtifact?(params: HostedRecoveredSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
  readTurnArtifactCommit(params: ReadTurnArtifactCommitRequest): Promise<ReadTurnArtifactCommitResponse>;
  commitGitChanges(params: Extract<AppServerRequest, { method: "git/commit" }>['params']): Promise<{ success: true }>;
  createGitBranch(params: Extract<AppServerRequest, { method: "git/branch" }>['params']): Promise<GitBranchMutationResult>;
  pushGitBranch(params: Extract<AppServerRequest, { method: "git/push" }>['params']): Promise<GitPushMutationResult>;
  createGitPullRequest(params: Extract<AppServerRequest, { method: "git/pullRequest" }>['params']): Promise<GitPullRequestMutationResult>;
  getCodeArtifactContent(params: CodeArtifactContentRequest): Promise<CodeArtifactContentResponse>;
  readHostedWorkspaceConfiguration(params: HostedWorkspaceConfigurationReadRequest): Promise<HostedWorkspaceConfiguration>;
  updateHostedWorkspaceConfiguration(params: HostedWorkspaceConfigurationUpdateRequest): Promise<HostedWorkspaceConfiguration>;
  listHostedWorkspaces(): Promise<HostedWorkspaceListResponse>;
  selectHostedWorkspace(params: HostedWorkspaceSelectRequest): Promise<HostedWorkspaceSelection>;
  listRepositories(params: RepositoryListRequest): Promise<RepositoryListResponse>;
  listRepositoryBranches(params: RepositoryBranchesRequest): Promise<RepositoryBranchesResponse>;
  getRepositoryTree(params: RepositoryTreeRequest): Promise<RepositoryTreeResponse>;
  getRepositoryContents(params: RepositoryContentsRequest): Promise<RepositoryContentsResult>;
  listWorkspaceFiles(params: LocalWorkspaceListFilesParams): Promise<LocalWorkspaceListFilesResult>;
  personalSkills(params: PersonalSkillRequest): Promise<PersonalSkillResult>;
  workspaceSkills(params: LocalSkillsParams): Promise<LocalSkillsResult>;
  listWorkspaceFileMentions(params: LocalWorkspaceFileMentionsParams): Promise<LocalWorkspaceFileMentionsResult>;
  readChatImageChunk(params: ChatImageReadParams, signal?: AbortSignal): Promise<ChatImageReadResult>;
  readWorkspaceFile(params: LocalWorkspaceReadFileParams): Promise<CheckoutReadFileResult>;
  getWorkspaceGrant(): Promise<LocalWorkspaceGrant | null>;
  listLocalWorkspaceProjects(): Promise<LocalWorkspaceProjectsResponse>;
  listLocalWorkspaceWorktrees(params: LocalWorkspaceWorktreesParams): Promise<LocalWorkspaceWorktreesResult>;
  forgetLocalWorkspaceProject(workspaceId: WorkspaceId): Promise<void>;
  grantWorkspace(source: WorkspaceGrantSource): Promise<LocalWorkspaceGrant>;
  listWorkspaceGrants(): Promise<LocalWorkspaceGrant[]>;
  selectWorkspaceGrant(workspaceId: LocalWorkspaceGrant["workspaceId"]): Promise<LocalWorkspaceGrant>;
  revokeWorkspace(workspaceId?: LocalWorkspaceGrant["workspaceId"]): Promise<void>;
  listThreads(): Promise<Thread[]>;
  createThread(
    title?: string,
    expectedWorkspace?: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">,
    child?: LocalChildRequest,
  ): Promise<Thread>;
  getThread(threadId: Thread["id"], signal?: AbortSignal): Promise<Thread>;
  renameThread(threadId: Thread["id"], title: string): Promise<Thread>;
  setThreadActivityReview(params: {
    threadId: Thread["id"];
    terminalTurnId: string;
    settled: boolean;
  }): Promise<Thread>;
  pinThread(threadId: Thread["id"]): Promise<Thread>;
  unpinThread(threadId: Thread["id"]): Promise<Thread>;
  archiveThread(threadId: Thread["id"]): Promise<Thread>;
  unarchiveThread(threadId: Thread["id"]): Promise<Thread>;
  getProviderCatalog(runId?: string): Promise<ProviderRegistryEntry[]>;
  getProviderModels(providerId: string, runId?: string, query?: BYOKDiscoveredProviderModelsQuery): Promise<BYOKDiscoveredProviderModelsResponse>;
  refreshProviderModels(providerId: string, runId?: string): Promise<BYOKDiscoveredProviderModelsRefreshResponse>;
  listProviderCredentials(runId?: string): Promise<BYOKCredential[]>;
  connectProviderCredential(runId: string | undefined, request: BYOKCredentialConnectRequest): Promise<BYOKCredential>;
  updateProviderCredential(runId: string | undefined, credentialId: string, request: BYOKCredentialUpdateRequest): Promise<BYOKCredential>;
  disconnectProviderCredential(runId: string | undefined, credentialId: string): Promise<void>;
  validateProviderCredential(runId: string | undefined, credentialId: string, request: BYOKCredentialValidateRequest): Promise<BYOKCredentialValidateResponse>;
  readProviderPreferences(runId?: string, localScope?: LocalProviderPreferenceScope): Promise<BYOKPreference>;
  updateProviderPreferences(runId: string | undefined, request: BYOKPreferencesUpdateRequest, localScope?: LocalProviderPreferenceScope): Promise<BYOKPreference>;
  getLocalModelVisibility(scope?: LocalProviderPreferenceScope): Promise<Record<string, string[]>>;
  setLocalProviderVisibleModels(providerId: string, modelIds: string[], scope?: LocalProviderPreferenceScope): Promise<Record<string, string[]>>;
  resolveProviderPreferences(runId: string | undefined, request: BYOKResolveRequest): Promise<BYOKResolution>;
  getProviderSelection(): Promise<ProviderSelection | null>;
  selectProvider(providerId: string, modelId: string): Promise<ProviderSelection>;
  clearProviderSelection(): Promise<null>;
};

// Only the exact SDK reader returns a freshly parsed thread/history envelope.
// Wrappers and injected readers still need validation at the iterator boundary.
const historyReaders = new WeakSet<AppServerClient["getThreadHistoryPage"]>();
export function isParsedHistoryReader(reader: AppServerClient["getThreadHistoryPage"]): boolean {
  return historyReaders.has(reader);
}

export function createAppServerClient(
  options: AppServerClientOptions,
): AppServerClient {
  const client: AppServerClient = {
    listHarnessConnections: (params) => request(options, { method: "harness/connections/list", params: HarnessConnectionsListRequestSchema.parse(params) }, AppServerResultSchemas["harness/connections/list"]),
    checkOpenCodeGoQuota: async (params, signal) => {
      signal?.throwIfAborted();
      const selected = HarnessOpenCodeGoQuotaRequestSchema.parse(params);
      const result = await request(options, {
        method: "harness/opencode-go/quota", params: selected,
      }, AppServerResultSchemas["harness/opencode-go/quota"], signal);
      signal?.throwIfAborted();
      if (result.workspaceId !== selected.workspaceId || result.environmentId !== selected.environmentId ||
          result.connectionId !== selected.connectionId) {
        throw invalidResponse("harness/opencode-go/quota", "OpenCode Go allowance does not match the selected connection");
      }
      return result;
    },
    setupHarness: (params) => request(options, { method: "harness/setup", params: HarnessSetupRequestSchema.parse(params) }, AppServerResultSchemas["harness/setup"]),
    getHarnessStatus: (params) => request(options, { method: "harness/status", params: HarnessStatusRequestSchema.parse(params) }, AppServerResultSchemas["harness/status"]),
    generateHarnessText: async (input, signal) => {
      signal?.throwIfAborted();
      const params = HarnessGenerateRequestSchema.parse(input);
      const result = await request(options, { method: "harness/generate", params }, AppServerResultSchemas["harness/generate"], signal);
      signal?.throwIfAborted();
      if (result.workspaceId !== params.workspaceId || result.environmentId !== params.environmentId ||
          result.instanceId !== params.instanceId || result.connectionId !== params.connectionId ||
          result.modelId !== params.modelId)
        throw invalidResponse("harness/generate", "Agent response scope changed");
      return result;
    },
    getHarnessModels: (params) => request(options, { method: "harness/models", params: HarnessModelsRequestSchema.parse(params) }, AppServerResultSchemas["harness/models"]),
    readHarnessSelection: (params) => request(options, { method: "harness/selection/read", params: HarnessSelectionReadRequestSchema.parse(params) }, AppServerResultSchemas["harness/selection/read"]),
    selectHarness: (params) => request(options, { method: "harness/selection/select", params: HarnessSelectRequestSchema.parse(params) }, AppServerResultSchemas["harness/selection/select"]),
    personalSkills: (params) => request(options, {
      method: "account/skills", params: PersonalSkillRequest.parse(params),
    }, AppServerResultSchemas["account/skills"]),
    workspaceSkills: (params) => request(options, {
      method: "workspace/skills", params: LocalSkillsParamsSchema.parse(params),
    }, AppServerResultSchemas["workspace/skills"]),
    listWorkspaceFileMentions: (params) => request(options, {
      method: "workspace/fileMentions", params: LocalWorkspaceFileMentionsParamsSchema.parse(params),
    }, AppServerResultSchemas["workspace/fileMentions"]),
    readChatImageChunk: (params, signal) => request(options, {
      method: "media/readImage", params: ChatImageReadParamsSchema.parse(params),
    }, AppServerResultSchemas["media/readImage"], signal),
    listWorkspaceFiles: (params) => request(options, {
      method: "workspace/listFiles", params: LocalWorkspaceListFilesParamsSchema.parse(params),
    }, AppServerResultSchemas["workspace/listFiles"]),
    readWorkspaceFile: (params) => request(options, {
      method: "workspace/readFile", params: LocalWorkspaceReadFileParamsSchema.parse(params),
    }, AppServerResultSchemas["workspace/readFile"]),
    startTurn: async (params) => (await request(options, {
      method: "turn/start", params: LocalTurnStartParamsSchema.parse(params),
    }, AppServerResultSchemas["turn/start"])).admission,
    getTurn: async (turnId, signal) => (await request(options, {
      method: "turn/get", params: { turnId: TurnIdSchema.parse(turnId) },
    }, AppServerResultSchemas["turn/get"], signal)).admission,
    getThreadHistoryPage: async (params, signal) => {
      const latest = params.latest;
      const page = await request(options, {
        method: "thread/history", params,
      }, AppServerResultSchemas["thread/history"], signal);
      if (latest && typeof page.hasEarlier !== "boolean") {
        throw invalidResponse("thread/history", "Latest history did not include its earlier-history receipt");
      }
      return page;
    },
    interruptLocalTurn: (params) => request(options, {
      method: "turn/interrupt", params: LocalTurnInterruptParamsSchema.parse(params),
    }, AppServerResultSchemas["turn/interrupt"]),
    initialize: async (requestedCapabilities = []) => {
      const result = await request(options, {
        method: "initialize",
        params: {
          client: { id: options.clientId, version: options.clientVersion },
          requestedCapabilities: [...requestedCapabilities],
        },
      }, AppServerResultSchemas.initialize);
      return result;
    },
    sidebarPreferences: params => request(options, {
      method: "sidebar/preferences", params,
    }, AppServerResultSchemas["sidebar/preferences"]),
    reviewedHandoffs: params => request(options, {
      method: "handoff/reviewed", params,
    }, AppServerResultSchemas["handoff/reviewed"]),
    listSessions: async (params) => {
      const list = (fields: { includeActivity?: boolean; includeActivityContext?: boolean; includeDispatch?: boolean }) => request(options, {
        method: "session/list", params: fields,
      }, AppServerResultSchemas["session/list"]);
      // Strict older servers reject unknown request fields. Keep their activity
      // receipts even when they cannot describe the execution environment yet.
      const activity = { includeActivity: true, includeActivityContext: true };
      const optionsByVersion = params?.includeActivity
        ? [{ ...activity, includeDispatch: true }, activity, { includeActivity: true }]
        : [{ includeDispatch: true }];
      for (const fields of optionsByVersion) {
        try {
          return (await list(fields)).sessions;
        } catch (error) {
          if (!(error instanceof AppServerClientError) || error.serverCode !== "invalid_request") throw error;
        }
      }
      return (await list({})).sessions;
    },
    listArchivedSessions: async () => {
      const list = (params: { includeDispatch?: boolean }) => request(options, {
        method: "session/archived", params,
      }, AppServerResultSchemas["session/archived"]);
      try {
        return (await list({ includeDispatch: true })).sessions;
      } catch (error) {
        if (!(error instanceof AppServerClientError) || error.serverCode !== "invalid_request") throw error;
        return (await list({})).sessions;
      }
    },
    getSessionWorkspaceContext: async (sessionId, runId, signal) => request(options, {
      method: "session/workspaceContext", params: { sessionId, ...(runId ? { runId } : {}) },
    }, AppServerResultSchemas["session/workspaceContext"], signal),
    getSessionPullRequests: async (sessionId, signal) => {
      const read = (includePublishedTurn?: true) => request(options, {
        method: "session/pullRequests", params: { sessionId, ...(includePublishedTurn ? { includePublishedTurn } : {}) },
      }, AppServerResultSchemas["session/pullRequests"], signal);
      try { return await read(true); }
      catch (error) {
        if (!(error instanceof AppServerClientError) || error.serverCode !== "invalid_request") throw error;
        return read();
      }
    },
    setSessionActivityReview: async (sessionId, terminalTurnId, settled) => request(options, {
      method: "session/activityReview", params: { sessionId, terminalTurnId, settled },
    }, AppServerResultSchemas["session/activityReview"]),
    acknowledgeSessionReadReceipt: async (sessionId, terminalTurnId) => request(options, {
      method: "session/readReceipt", params: { sessionId, terminalTurnId },
    }, AppServerResultSchemas["session/readReceipt"]),
    createSession: async (params) => (await request(options, { method: "session/create", params }, AppServerResultSchemas["session/create"])).session,
    renameSession: async (sessionId, title) => (await request(options, { method: "session/rename", params: { sessionId, title } }, AppServerResultSchemas["session/rename"])).session,
    pinSession: async (sessionId) => (await request(options, { method: "session/pin", params: { sessionId } }, AppServerResultSchemas["session/pin"])).session,
    unpinSession: async (sessionId) => (await request(options, { method: "session/unpin", params: { sessionId } }, AppServerResultSchemas["session/unpin"])).session,
    archiveSession: async (sessionId) => (await request(options, { method: "session/archive", params: { sessionId } }, AppServerResultSchemas["session/archive"])).session,
    unarchiveSession: async (sessionId) => (await request(options, { method: "session/unarchive", params: { sessionId } }, AppServerResultSchemas["session/unarchive"])).session,
    deleteArchivedSession: async (sessionId) => { await request(options, { method: "session/delete", params: { sessionId } }, AppServerResultSchemas["session/delete"]); },
    getConversationHistoryPage: async (params, signal) => request(options, {
      method: "session/history", params,
    }, AppServerResultSchemas["session/history"], signal),
    reserveTurnScope: async (params) => turnScopeRequest(options, {
      method: "turn/reserve", params,
    }, AppServerResultSchemas["turn/reserve"]),
    submitHostedChat: async (params, beforeSend, onResponse) => {
      const envelope = AppServerRequestSchema.parse({
        protocolVersion: APP_SERVER_PROTOCOL_VERSION,
        method: "turn/submit",
        params,
      });
      let payload: unknown;
      let metadata: { status: number; headers: Headers };
      try {
        if (!options.transport.requestWithMetadata) {
          throw new Error("Hosted chat submission requires response metadata transport support");
        }
        const response = await options.transport.requestWithMetadata(
          envelope,
          undefined,
          (responseMetadata) => {
            // Observe the actual HTTP status and four headers before App Server JSON parsing
            // or body draining can fail.
            onResponse?.({
              ...acknowledgementFromHeaders(responseMetadata.headers),
              runtimeStatus: responseMetadata.status,
              httpStatus: responseMetadata.status,
            });
          },
          (candidate) => {
            const frozen = beforeSend(candidate);
            let frozenEnvelope: unknown;
            try {
              frozenEnvelope = JSON.parse(frozen) as unknown;
            } catch {
              throw new TypeError("Frozen chat submission envelope is invalid");
            }
            const validatedFrozenEnvelope = AppServerRequestSchema.parse(frozenEnvelope);
            if (validatedFrozenEnvelope.method !== "turn/submit") {
              throw new TypeError("Frozen chat submission envelope is not turn/submit");
            }
            return frozen;
          },
        );
        payload = response.payload;
        metadata = response.metadata;
      } catch (error) {
        throw new AppServerClientError("transport", "App Server request failed", envelope.method, undefined, undefined, error);
      }
      const parsed = AppServerResponseSchema.safeParse(payload);
      if (!parsed.success || parsed.data.method !== "turn/submit") {
        throw invalidResponse(envelope.method, "App Server returned an invalid response envelope");
      }
      if (parsed.data.ok === false) {
        throw new AppServerClientError("server_error", parsed.data.error.message, envelope.method, parsed.data.error.code, parsed.data.error);
      }
      const result = parsed.data.result;
      const headersAck = acknowledgementFromHeaders(metadata.headers);
      const acknowledgement = { ...result, ...headersAck, httpStatus: metadata.status };
      return acknowledgement;
    },
    getTurnScope: async (params, signal) => {
      try {
        return await turnScopeRequest(options, { method: "turn/scope", params }, AppServerResultSchemas["turn/scope"], signal);
      } catch (error) {
        if (error instanceof ConversationScopeHttpError && error.status === 404) return null;
        throw error;
      }
    },
    interruptTurn: (params) => request(options, {
      method: "turn/interrupt",
      params: InterruptTurnRequestSchema.parse(params),
    }, AppServerResultSchemas["turn/interrupt"]),
    resumeTurn: (params) => request(options, {
      method: "turn/resume", params,
    }, AppServerResultSchemas["turn/resume"]),
    steerTurn: (params) => request(options, {
      method: "turn/steer", params,
    }, AppServerResultSchemas["turn/steer"]),
    enqueueThreadInput: (params) => request(options, {
      method: "thread/input/enqueue", params,
    }, AppServerResultSchemas["thread/input/enqueue"]),
    listThreadInputs: (params, operation) => request(options, {
      method: "thread/input/list", params,
    }, AppServerResultSchemas["thread/input/list"], operation?.signal),
    updateThreadInput: (params) => request(options, {
      method: "thread/input/update", params,
    }, AppServerResultSchemas["thread/input/update"]),
    removeThreadInput: (params) => request(options, {
      method: "thread/input/remove", params,
    }, AppServerResultSchemas["thread/input/remove"]),
    steerQueuedThreadInput: (params) => request(options, {
      method: "thread/input/steer", params,
    }, AppServerResultSchemas["thread/input/steer"]),
    startQueuedThreadInput: (params) => request(options, {
      method: "thread/input/start", params,
    }, AppServerResultSchemas["thread/input/start"]),
    readLocalSubagentGraph: (params) => request(options, {
      method: "thread/subagentGraph", params: LocalSubagentGraphParamsSchema.parse(params),
    }, AppServerResultSchemas["thread/subagentGraph"]),
    readLocalSubagentRequests: (params) => request(options, {
      method: "thread/subagentRequests", params: LocalSubagentRequestsParamsSchema.parse(params),
    }, AppServerResultSchemas["thread/subagentRequests"]),
    replayLocalSubagentLifecycleEvents: async (params, operationOptions) => {
      const signal = operationOptions?.signal;
      signal?.throwIfAborted();
      const verified = LocalSubagentLifecycleEventsParamsSchema.parse(params);
      const { workspaceId, threadId, runId, turnId, runAttemptId, child, afterSequence } = verified;
      const scope = { workspaceId, threadId, runId, turnId, runAttemptId, child };
      const method = "turn/subagentLifecycleEvents";
      const result = await replayWithEventBytes(method, { turnId: scope.child.turnId, afterSequence },
        () => request(options, { method, params: verified }, AppServerResultSchemas[method], signal),
        ({ eventId, sha256, sequence, offset, limit }) => request(options, {
          method: "turn/subagentLifecycleEventChunk", params: { ...scope, eventId, sha256, sequence, offset, limit },
        }, AppServerResultSchemas["turn/subagentLifecycleEventChunk"], signal), signal);
      if (result.events.some((event) => event.turnId !== scope.child.turnId ||
          event.threadId !== scope.child.threadId || event.runAttemptId !== scope.child.runAttemptId))
        throw invalidResponse(method, "Child lifecycle event did not match the requested scope");
      return result;
    },
    readLocalSubagentLifecycleEventChunk: async (params, operationOptions) => {
      const signal = operationOptions?.signal;
      signal?.throwIfAborted();
      const verified = LocalSubagentLifecycleEventChunkParamsSchema.parse(params);
      const method = "turn/subagentLifecycleEventChunk";
      const result = await request(options, { method, params: verified }, AppServerResultSchemas[method]);
      signal?.throwIfAborted();
      if (result.reference.turnId !== verified.child.turnId || result.reference.eventId !== verified.eventId ||
          result.reference.sha256 !== verified.sha256 || result.reference.sequence !== verified.sequence ||
          result.offset !== verified.offset || (verified.limit !== undefined && result.byteLength > verified.limit))
        throw invalidResponse(method, "Child lifecycle chunk did not match the requested reference and range");
      return result;
    },
    replayLifecycleEvents: async (params, operationOptions) => {
      const signal = operationOptions?.signal;
      signal?.throwIfAborted();
      const verified = ReplayLifecycleEventsRequestSchema.parse(params);
      return replayWithEventBytes("turn/lifecycleEvents", verified,
        () => request(options, { method: "turn/lifecycleEvents", params: verified }, AppServerResultSchemas["turn/lifecycleEvents"], signal),
        (chunk) => request(options, { method: "turn/lifecycleEventChunk", params: chunk }, AppServerResultSchemas["turn/lifecycleEventChunk"], signal), signal);
    },
    getTurnDiff: async (params) => request(options, {
      method: "turn/diff", params,
    }, AppServerResultSchemas["turn/diff"]),
    closeDeviceSlot: async (input, signal) => {
      const params = CloseDeviceSlotSchema.parse(input);
      const result = await request(options, { method: "turn/userInput", params }, DeviceSlotReceiptSchema, signal);
      if (JSON.stringify(result.slot) !== JSON.stringify(params))
        throw invalidResponse("turn/userInput", "Publication closure scope changed");
      return result.admitted;
    },
    claimChat: async (input, signal) => {
      const params = PrivateChatRequestSchema.parse(input);
      const result = await request(options, { method: "turn/userInput", params }, PrivateChatResultSchema, signal);
      if (result.threadId !== params.threadId || result.turnId !== params.turnId ||
          result.runAttemptId !== params.runAttemptId || result.requestId !== params.requestId ||
          result.itemId !== params.itemId || result.action !== params.action || result.privateRef !== params.privateRef)
        throw invalidResponse("turn/userInput", "Chat claim identity changed");
      return result;
    },
    cloudReview: async (params, signal) => {
      const result = await request(options, { method: "turn/userInput", params }, PrivateReviewResultSchema, signal);
      if (result.turnId !== params.turnId || result.threadId !== params.threadId || result.runAttemptId !== params.runAttemptId ||
          result.requestId !== params.requestId || JSON.stringify(result.refs) !== JSON.stringify(params.refs) ||
          result.assignments.length !== params.refs.length || (result.decision && result.decision.slots.length !== params.refs.length))
        throw invalidResponse("turn/userInput", "Private proposal identity changed");
      return result;
    },
    submitUserInputResponse: async (params) => {
      const result = await request(options, { method: "turn/userInput", params }, AppServerResultSchemas["turn/userInput"]);
      if (!("type" in result)) throw invalidResponse("turn/userInput", "Expected a question receipt");
      return result;
    },
    submitLifecycleApproval: async (params) => request(options, {
      method: "turn/approval", params,
    }, AppServerResultSchemas["turn/approval"]),
    async readWorkerApproval(scope, signal) {
      const method = "turn/workerApproval";
      const params = WorkerApprovalScopeSchema.parse(scope);
      const review = await request(options, { method, params }, AppServerResultSchemas[method], signal);
      signal?.throwIfAborted();
      if (JSON.stringify(review.scope) !== JSON.stringify(params))
        throw invalidResponse(method, "Worker approval changed");
      return review;
    },
    async readLocalWorkerReplies(params, signal) {
      const method = "turn/localWorkerReplies";
      const { transcript, turnId, runAttemptId, delegationId, childTurnIds } = params;
      const result = await request(options, { method, params }, AppServerResultSchemas[method], signal);
      const actual = result.transcript;
      if (actual.workspaceId !== transcript.workspaceId || actual.threadId !== transcript.threadId ||
          actual.runId !== transcript.runId || actual.turnId !== transcript.turnId ||
          actual.runAttemptId !== transcript.runAttemptId || actual.child.threadId !== transcript.child.threadId ||
          actual.child.runId !== transcript.child.runId || actual.child.turnId !== turnId ||
          actual.child.runAttemptId !== runAttemptId || actual.child.delegationId !== transcript.child.delegationId ||
          result.turnId !== turnId || result.runAttemptId !== runAttemptId || result.delegationId !== delegationId ||
          result.replies.length > 1 || result.replies.some(reply => reply.childTurnId !== childTurnIds[0])) {
        throw invalidResponse(method, "Local reply does not match the requested transcript and generation");
      }
      return result;
    },
    async readWorkerReplies(params, signal) {
      const method = "turn/workerReplies";
      const { turnId, runAttemptId, delegationId } = params;
      const remaining = new Set(params.childTurnIds);
      const result = await request(options, { method, params }, AppServerResultSchemas[method], signal);
      if (result.turnId !== turnId || result.runAttemptId !== runAttemptId || result.delegationId !== delegationId ||
          result.replies.some(reply => !remaining.delete(reply.childTurnId))) {
        throw invalidResponse(method, "Worker replies do not match the requested generations");
      }
      return result;
    },
    async messageSubagent(params) {
      const method = "turn/messageSubagent";
      const { workspaceId, sessionId, threadId, runId, turnId, runAttemptId, delegationId, messageId } = params;
      const receipt = await request(options, { method, params }, AppServerResultSchemas[method]);
      if (receipt.workspaceId !== workspaceId || receipt.sessionId !== sessionId ||
          receipt.threadId !== threadId || receipt.runId !== runId || receipt.turnId !== turnId ||
          receipt.runAttemptId !== runAttemptId || receipt.delegationId !== delegationId ||
          receipt.childTurnId !== params.childTurnId || receipt.messageId !== messageId) {
        throw invalidResponse(method, "Subagent message receipt does not match the request");
      }
      return receipt;
    },
    interruptSubagent: (params) => request(options, {
      method: "turn/interruptSubagent", params,
    }, AppServerResultSchemas["turn/interruptSubagent"]),
    turnPermissions: async (params) => request(options, {
      method: "turn/permissions", params,
    }, AppServerResultSchemas["turn/permissions"]),
    compactTurn: async (params) => request(options, {
      method: "turn/compact", params,
    }, AppServerResultSchemas["turn/compact"]),
    getLatestEditArtifactReviewSource: async ({ runId, sessionId, identity }) => request(options, {
      method: "artifact/reviewLatest",
      params: { runId, ...(sessionId ? { sessionId } : {}), ...identity },
    }, AppServerResultSchemas["artifact/reviewLatest"]),
    getEditArtifactReviewSourceByMessage: async ({ runId, assistantMessageId, identity }) => request(options, {
      method: "artifact/reviewByMessage",
      params: { runId, assistantMessageId, ...identity },
    }, AppServerResultSchemas["artifact/reviewByMessage"]),
    getEditArtifactDiff: async ({ artifactId, path, identity }) => request(options, {
      method: "artifact/diff",
      params: { artifactId, path, ...identity },
    }, AppServerResultSchemas["artifact/diff"]),
    inspectCheckout: (params) => request(options, {
      method: "checkout/inspect", params: InspectionParamsSchema.parse(params),
    }, AppServerResultSchemas["checkout/inspect"]),
    listCheckoutFiles: (params) => request(options, {
      method: "checkout/listFiles", params: CheckoutListFilesParamsSchema.parse(params),
    }, AppServerResultSchemas["checkout/listFiles"]),
    readCheckoutFile: (params) => request(options, {
      method: "checkout/readFile", params: CheckoutReadParamsSchema.parse(params),
    }, AppServerResultSchemas["checkout/readFile"]),
    listGitComparisonRefs: (params) => request(options, {
      method: "git/comparisonRefs", params,
    }, AppServerResultSchemas["git/comparisonRefs"]),
    getGitStatus: (params, signal) => request(options, {
      method: "git/status", params,
    }, AppServerResultSchemas["git/status"], signal),
    getGitDiff: (params, signal) => request(options, {
      method: "git/diff", params,
    }, AppServerResultSchemas["git/diff"], signal),
    stageGitFiles: (params) => requestGitMutation(options, {
      method: "git/stage", params,
    }, AppServerResultSchemas["git/stage"]),
    commitTurnArtifact: (params) => request(options, {
      method: "git/commitTurnArtifact", params: CommitTurnArtifactRequestSchema.parse(params),
    }, CommitTurnArtifactResponseSchema),
    readTurnArtifactCommit: (params) => request(options, {
      method: "git/readTurnArtifactCommit", params: ReadTurnArtifactCommitRequestSchema.parse(params),
    }, ReadTurnArtifactCommitResponseSchema),
    getHostedSavedCommitTarget: (params) => request(options, {
      method: "git/hostedSavedCommitTarget", params: HostedSavedCommitTargetRequestSchema.parse(params),
    }, AppServerResultSchemas["git/hostedSavedCommitTarget"]),
    commitHostedSavedArtifact: (params) => request(options, {
      method: "git/commitHostedSavedArtifact", params: HostedSavedCommitRequestSchema.parse(params),
    }, AppServerResultSchemas["git/commitHostedSavedArtifact"]),
    lookupHostedSavedCommit: (params) => request(options, {
      method: "git/lookupHostedSavedCommit", params: HostedSavedCommitRequestSchema.parse(params),
    }, AppServerResultSchemas["git/lookupHostedSavedCommit"]),
    publishHostedWorkspaceDraft: (params) => request(options, {
      method: "git/publishHostedWorkspaceDraft", params: HostedWorkspaceDraftRequestSchema.parse(params),
    }, AppServerResultSchemas["git/publishHostedWorkspaceDraft"]),
    publishHostedSavedArtifact: (params) => request(options, {
      method: "git/publishHostedSavedArtifact", params: HostedSavedPublicationRequestSchema.parse(params),
    }, AppServerResultSchemas["git/publishHostedSavedArtifact"]),
    recoverHostedSavedCommit: (params) => request(options, {
      method: "git/recoverHostedSavedCommit", params: HostedSavedCommitRecoveryRequestSchema.parse(params),
    }, AppServerResultSchemas["git/recoverHostedSavedCommit"]),
    publishRecoveredHostedSavedArtifact: (params) => request(options, {
      method: "git/publishRecoveredHostedSavedArtifact", params: HostedRecoveredSavedPublicationRequestSchema.parse(params),
    }, AppServerResultSchemas["git/publishRecoveredHostedSavedArtifact"]),
    commitGitChanges: (params) => requestGitMutation(options, {
      method: "git/commit", params,
    }, AppServerResultSchemas["git/commit"]),
    createGitBranch: (params) => requestGitMutation(options, {
      method: "git/branch", params,
    }, AppServerResultSchemas["git/branch"]),
    pushGitBranch: (params) => requestGitMutation(options, {
      method: "git/push", params,
    }, AppServerResultSchemas["git/push"]),
    createGitPullRequest: (params) => requestGitMutation(options, {
      method: "git/pullRequest", params,
    }, AppServerResultSchemas["git/pullRequest"]),
    getCodeArtifactContent: async (params) => request(options, {
      method: "artifact/codeContent",
      params,
    }, AppServerResultSchemas["artifact/codeContent"]),
    readHostedWorkspaceConfiguration: async (params) => request(options, { method: "workspace/configuration/read", params: HostedWorkspaceConfigurationReadRequestSchema.parse(params) }, AppServerResultSchemas["workspace/configuration/read"]),
    updateHostedWorkspaceConfiguration: async (params) => request(options, { method: "workspace/configuration/update", params: HostedWorkspaceConfigurationUpdateRequestSchema.parse(params) }, AppServerResultSchemas["workspace/configuration/update"]),
    listHostedWorkspaces: async () => request(options, { method: "workspace/list", params: {} }, AppServerResultSchemas["workspace/list"]),
    selectHostedWorkspace: async (params) => (await request(options, { method: "workspace/select", params }, AppServerResultSchemas["workspace/select"])).selection,
    listRepositories: async (params) => request(options, {
      method: "repository/list", params,
    }, AppServerResultSchemas["repository/list"]),
    listRepositoryBranches: async (params) => request(options, {
      method: "repository/branches", params,
    }, AppServerResultSchemas["repository/branches"]),
    getRepositoryTree: async (params) => request(options, {
      method: "repository/tree", params,
    }, AppServerResultSchemas["repository/tree"]),
    getRepositoryContents: async (params) => request(options, {
      method: "repository/contents", params,
    }, AppServerResultSchemas["repository/contents"]),
    listLocalWorkspaceProjects: async () => request(options, {
      method: "workspace/localProjects", params: {},
    }, AppServerResultSchemas["workspace/localProjects"]),
    listLocalWorkspaceWorktrees: async (params) => request(options, {
      method: "workspace/localWorktrees", params,
    }, AppServerResultSchemas["workspace/localWorktrees"]),
    forgetLocalWorkspaceProject: async (workspaceId) => {
      await request(options, { method: "workspace/forgetLocalProject", params: { workspaceId } }, AppServerResultSchemas["workspace/forgetLocalProject"]);
    },
    getWorkspaceGrant: async () => {
      const result = await request(options, {
        method: "workspace/current",
        params: {},
      }, AppServerResultSchemas["workspace/current"]);
      return result.grant;
    },
    grantWorkspace: async (source) => {
      const result = await request(options, {
        method: "workspace/grant",
        params: source,
      }, AppServerResultSchemas["workspace/grant"]);
      const grant = result.grant;
      if (!grant) {
        throw invalidResponse("workspace/grant", "App Server did not return a workspace grant");
      }
      return grant;
    },
    listWorkspaceGrants: async () => (await request(options, {
      method: "workspace/grants", params: {},
    }, AppServerResultSchemas["workspace/grants"])).grants,
    selectWorkspaceGrant: async (workspaceId) => {
      const result = await request(options, { method: "workspace/selectGrant", params: { workspaceId } }, AppServerResultSchemas["workspace/selectGrant"]);
      if (!result.grant || result.grant.workspaceId !== workspaceId) {
        throw invalidResponse("workspace/selectGrant", "App Server did not return the selected workspace grant");
      }
      return result.grant;
    },
    revokeWorkspace: async (workspaceId) => {
      const result = await request(options, {
        method: "workspace/revoke",
        params: workspaceId === undefined ? {} : { workspaceId },
      }, AppServerResultSchemas["workspace/revoke"]);
      void result;
    },
    listThreads: async () => {
      const result = await request(options, { method: "thread/list", params: {} }, AppServerResultSchemas["thread/list"]);
      return result.threads;
    },
    createThread: async (title, expectedWorkspace, child) => {
      const { thread } = await request(options, {
        method: "thread/create",
        params: {
          ...(title === undefined ? {} : { title }),
          ...(expectedWorkspace ? { expectedWorkspace } : {}),
          ...(child ? { child } : {}),
        },
      }, AppServerResultSchemas["thread/create"]);
      if (thread.parentThreadId !== child?.parentThreadId ||
          (expectedWorkspace && thread.workspaceId !== expectedWorkspace.workspaceId) ||
          (child && thread.id !== localChildThreadId(child))) {
        throw invalidResponse("thread/create", "Created chat did not match its requested origin.");
      }
      return thread;
    },
    getThread: async (threadId, signal) => {
      const result = await request(options, {
        method: "thread/get",
        params: { threadId: ThreadIdSchema.parse(threadId) },
      }, AppServerResultSchemas["thread/get"], signal);
      return result.thread;
    },
    renameThread: async (threadId, title) => {
      const result = await request(options, {
        method: "thread/rename",
        params: { threadId: ThreadIdSchema.parse(threadId), title },
      }, AppServerResultSchemas["thread/rename"]);
      return result.thread;
    },
    setThreadActivityReview: async ({ threadId, terminalTurnId, settled }) => (await request(options, {
      method: "thread/activityReview",
      params: { threadId, terminalTurnId: TurnIdSchema.parse(terminalTurnId), settled },
    }, AppServerResultSchemas["thread/activityReview"])).thread,
    pinThread: async (threadId) => (await request(options, {
      method: "thread/pin", params: { threadId: ThreadIdSchema.parse(threadId) },
    }, AppServerResultSchemas["thread/pin"])).thread,
    unpinThread: async (threadId) => (await request(options, {
      method: "thread/unpin", params: { threadId: ThreadIdSchema.parse(threadId) },
    }, AppServerResultSchemas["thread/unpin"])).thread,
    archiveThread: async (threadId) => {
      const result = await request(options, {
        method: "thread/archive",
        params: { threadId: ThreadIdSchema.parse(threadId) },
      }, AppServerResultSchemas["thread/archive"]);
      return result.thread;
    },
    unarchiveThread: async (threadId) => {
      const result = await request(options, {
        method: "thread/unarchive",
        params: { threadId: ThreadIdSchema.parse(threadId) },
      }, AppServerResultSchemas["thread/unarchive"]);
      return result.thread;
    },
    getProviderCatalog: async (runId) => {
      const result = await request(options, { method: "provider/catalog", params: runId === undefined ? {} : { runId: RunIdSchema.parse(runId) } }, AppServerResultSchemas["provider/catalog"]);
      return result.providers;
    },
    getProviderModels: async (providerId, runId, query) => {
      const result = await request(options, {
        method: "provider/models",
        params: { providerId: ProviderIdSchema.parse(providerId), ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), ...(query === undefined ? {} : { query }) },
      }, AppServerResultSchemas["provider/models"]);
      return result;
    },
    refreshProviderModels: async (providerId, runId) => request(options, { method: "provider/models/refresh", params: { providerId, ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }) } }, AppServerResultSchemas["provider/models/refresh"]),
    listProviderCredentials: async (runId) => request(options, { method: "provider/credentials/list", params: runId === undefined ? {} : { runId: RunIdSchema.parse(runId) } }, AppServerResultSchemas["provider/credentials/list"]),
    connectProviderCredential: async (runId, payload) => request(options, { method: "provider/credentials/connect", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), request: payload } }, AppServerResultSchemas["provider/credentials/connect"]),
    updateProviderCredential: async (runId, credentialId, payload) => request(options, { method: "provider/credentials/update", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), credentialId, request: payload } }, AppServerResultSchemas["provider/credentials/update"]),
    disconnectProviderCredential: async (runId, credentialId) => { await request(options, { method: "provider/credentials/disconnect", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), credentialId } }, AppServerResultSchemas["provider/credentials/disconnect"]); },
    validateProviderCredential: async (runId, credentialId, payload) => request(options, { method: "provider/credentials/validate", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), credentialId, request: payload } }, AppServerResultSchemas["provider/credentials/validate"]),
    readProviderPreferences: async (runId, localScope) => request(options, { method: "provider/preferences/read", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), ...(localScope === undefined ? {} : { localScope: LocalProviderPreferenceScopeSchema.parse(localScope) }) } }, AppServerResultSchemas["provider/preferences/read"]),
    updateProviderPreferences: async (runId, payload, localScope) => request(options, { method: "provider/preferences/update", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), ...(localScope === undefined ? {} : { localScope: LocalProviderPreferenceScopeSchema.parse(localScope) }), request: payload } }, AppServerResultSchemas["provider/preferences/update"]),
    getLocalModelVisibility: async (scope) => request(options, {
      method: "provider/local-model-visibility/read",
      params: scope === undefined ? {} : { localScope: LocalProviderPreferenceScopeSchema.parse(scope) },
    }, AppServerResultSchemas["provider/local-model-visibility/read"]),
    setLocalProviderVisibleModels: async (providerId, modelIds, scope) => request(options, {
      method: "provider/local-model-visibility/set",
      params: { providerId, modelIds, ...(scope === undefined ? {} : { localScope: LocalProviderPreferenceScopeSchema.parse(scope) }) },
    }, AppServerResultSchemas["provider/local-model-visibility/set"]),
    resolveProviderPreferences: async (runId, payload) => request(options, { method: "provider/resolve", params: { ...(runId === undefined ? {} : { runId: RunIdSchema.parse(runId) }), request: payload } }, AppServerResultSchemas["provider/resolve"]),
    getProviderSelection: async () => {
      const result = await request(options, { method: "provider/current", params: {} }, AppServerResultSchemas["provider/current"]);
      return result.selection;
    },
    selectProvider: async (providerId, modelId) => {
      const result = await request(options, {
        method: "provider/select",
        params: { providerId: ProviderIdSchema.parse(providerId), modelId },
      }, AppServerResultSchemas["provider/select"]);
      return result.selection;
    },
    clearProviderSelection: async () => {
      const result = await request(options, { method: "provider/clear", params: {} }, AppServerResultSchemas["provider/clear"]);
      return result.selection;
    },
  };
  historyReaders.add(client.getThreadHistoryPage);
  return client;
}

async function turnScopeRequest<Schema extends z.ZodTypeAny>(
  options: AppServerClientOptions,
  requestInput: Omit<AppServerRequest, "protocolVersion">,
  resultSchema: Schema,
  signal?: AbortSignal,
): Promise<z.output<Schema>> {
  try {
    return await request(options, requestInput, resultSchema, signal);
  } catch (error) {
    if (error instanceof AppServerClientError && error.code === "server_error" && error.serverError) {
      const serverError = error.serverError;
      const statusByCode: Record<string, number> = {
        not_found: 404, unauthorized: 401, conflict: 409, invalid_request: 400, server_unavailable: 503,
      };
      const status = serverError.statusCode ?? statusByCode[serverError.code] ?? 500;
      const operationCode = "operationCode" in serverError && typeof serverError.operationCode === "string"
        ? serverError.operationCode
        : serverError.code;
      const retryable = "retryable" in serverError && typeof serverError.retryable === "boolean"
        ? serverError.retryable
        : undefined;
      throw new ConversationScopeHttpError({
        status,
        code: operationCode,
        message: serverError.message,
        retryable,
      });
    }
    if (error instanceof AppServerClientError && error.code === "transport") {
      const cause = error.cause;
      if (cause instanceof Error && cause.name === "AbortError") throw cause;
      if (cause && typeof cause === "object" && "name" in cause && cause.name === "AppServerTransportError") {
        const transportError = cause as { code?: unknown; statusCode?: unknown; serverCode?: unknown; message?: unknown; cause?: unknown };
        if (transportError.code === "aborted") {
          throw transportError.cause instanceof Error && transportError.cause.name === "AbortError"
            ? transportError.cause
            : new DOMException("The operation was aborted.", "AbortError");
        }
        if (typeof transportError.statusCode === "number" && transportError.statusCode >= 400) {
          throw new ConversationScopeHttpError({
            status: transportError.statusCode,
            code: typeof transportError.serverCode === "string" ? transportError.serverCode : `HTTP_${transportError.statusCode}`,
            message: typeof transportError.message === "string" ? transportError.message : "App Server request failed",
          });
        }
        if (transportError.cause !== undefined) throw transportError.cause;
        throw cause;
      }
      if (cause !== undefined) throw cause;
    }
    throw error;
  }
}

async function requestGitMutation<Schema extends z.ZodTypeAny>(
  options: AppServerClientOptions,
  requestInput: Omit<AppServerRequest, "protocolVersion">,
  resultSchema: Schema,
): Promise<z.output<Schema>> {
  try {
    return await request(options, requestInput, resultSchema);
  } catch (error) {
    if (!(error instanceof AppServerClientError) || error.code !== "server_error" || !error.serverError) {
      throw error;
    }
    const operationCode = "operationCode" in error.serverError
      ? error.serverError.operationCode
      : undefined;
    const code = GitMutationErrorCodeSchema.safeParse(operationCode);
    if (!code.success) throw error;
    const rawMetadata = "metadata" in error.serverError
      ? error.serverError.metadata
      : undefined;
    const metadata = GitMutationMetadataSchema.safeParse(rawMetadata);
    throw new GitMutationError(
      error.message,
      code.data,
      metadata.success ? metadata.data : undefined,
    );
  }
}

async function replayWithEventBytes(
  method: "turn/lifecycleEvents" | "turn/subagentLifecycleEvents",
  cursor: ReplayLifecycleEventsRequest,
  readPage: () => Promise<ReplayLifecycleEventsResponse>,
  readChunk: (params: ReadLifecycleEventChunkRequest) => Promise<ReadLifecycleEventChunkResponse>,
  signal?: AbortSignal,
): Promise<ReplayLifecycleEventsResponse> {
  try {
    const result = await readPage();
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof AppServerClientError) || error.code !== "server_error" ||
        error.method !== method || error.serverError?.statusCode !== 413 ||
        !("operationCode" in error.serverError) ||
        error.serverError.operationCode !== LIFECYCLE_EVENT_BYTE_READ_REQUIRED) throw error;
    const metadata = LifecycleEventBytesRequiredMetadataSchema.safeParse(
      "metadata" in error.serverError ? error.serverError.metadata : undefined,
    );
    if (!metadata.success || metadata.data.reference.turnId !== cursor.turnId ||
        metadata.data.reference.sequence !== (cursor.afterSequence ?? 0) + 1)
      throw invalidResponse(method, "Canonical lifecycle byte reference did not match the replay cursor");
    try {
      const event = await readLifecycleEventBytes(metadata.data.reference, readChunk, { signal, backend: cursor.backend });
      signal?.throwIfAborted();
      return { events: [event], nextSequence: event.sequence };
    } catch (readError) {
      signal?.throwIfAborted();
      if (readError instanceof LifecycleEventBytesError) throw invalidResponse(method, readError.message);
      throw readError;
    }
  }
}

async function request<Schema extends z.ZodTypeAny>(
  options: AppServerClientOptions,
  requestInput: Omit<AppServerRequest, "protocolVersion">,
  resultSchema: Schema,
  signal?: AbortSignal,
): Promise<z.output<Schema>> {
  signal?.throwIfAborted();
  const envelope = AppServerRequestSchema.parse({
    protocolVersion: APP_SERVER_PROTOCOL_VERSION,
    ...requestInput,
  });

  let payload: unknown;
  try {
    payload = signal
      ? await options.transport.request(envelope, undefined, signal)
      : await options.transport.request(envelope);
  } catch (error) {
    throw new AppServerClientError("transport", "App Server request failed", envelope.method, undefined, undefined, error);
  }

  // IPC can finish after a user switches threads. Avoid decoding stale pages.
  signal?.throwIfAborted();
  const parsed = AppServerResponseSchema.safeParse(payload);
  if (!parsed.success || parsed.data.method !== envelope.method) {
    throw invalidResponse(envelope.method, "App Server returned an invalid response envelope");
  }

  if (parsed.data.ok === false) {
    throw new AppServerClientError(
      "server_error",
      parsed.data.error.message,
      envelope.method,
      parsed.data.error.code,
      parsed.data.error,
    );
  }
  // The discriminated success envelope has already parsed this exact schema.
  // Only a caller supplying an additional refinement needs another pass.
  if (Object.is(resultSchema, AppServerResultSchemas[parsed.data.method])) {
    return parsed.data.result as z.output<Schema>;
  }
  return resultSchema.parse(parsed.data.result);
}

function invalidResponse(method: AppServerMethod, message: string) {
  return new AppServerClientError("invalid_response", message, method);
}

function acknowledgementFromHeaders(
  headers: Headers,
): Pick<HostedChatSubmissionAcknowledgement, "runId" | "threadId" | "turnId" | "runAttemptId"> {
  return {
    runId: headers.get("X-Run-Id"),
    threadId: headers.get("X-Thread-Id"),
    turnId: headers.get("X-Turn-Id"),
    runAttemptId: headers.get("X-Run-Attempt-Id"),
  };
}
