import type { PersonalSkillRequest, PersonalSkillResult } from "@repo/platform-protocol/skills";
import type { LocalSubagentGraphReads } from "./local-subagent-graph-reads.js";
import { LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES, LOCAL_SUBAGENT_REQUESTS_MAX_RESPONSE_BYTES } from "./local-subagent-graph-schema.js";
import type { LocalSkillsParams, LocalSkillsResult } from "./skills/contract.js";
import type {
  HarnessTeamRead, HarnessTeamRequest, HarnessTeamResponse,
  HarnessTeamSnapshotRequest, HarnessTeamSnapshot, HarnessTeamDetailRequest, HarnessTeamDetail,
} from "@repo/platform-protocol";
import { decideHarnessTransition } from "@repo/harness-core/client";
export { decideHarnessTransition, planHarnessTransition } from "@repo/harness-core/client";
import { HarnessSelectionResponseSchema, type HarnessSelectRequest } from "@repo/platform-protocol";
import type { HarnessOperations } from "./harness/HarnessOperations.js";
export type { HarnessOperations } from "./harness/HarnessOperations.js";
export { UserInputResponses } from "./user-input-responses.js";
import type { LocalProviderPreferenceScope } from "./protocol.js";
import type { HostedWorkspaceDraftRequest, HostedSavedCommitRequest, HostedSavedCommitResult, HostedSavedCommitTarget, HostedSavedCommitTargetRequest, HostedSavedPublicationRequest, HostedSavedPublicationResult } from "./protocol.js";
import type { HostedRecoveredSavedPublicationRequest, HostedSavedCommitRecoveryRequest, HostedSavedCommitRecoveryResult } from "./protocol.js";
import { APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES, appServerJsonByteLength } from "@repo/platform-protocol";
import type { LocalWorkspaceListFilesParams, LocalWorkspaceListFilesResult, LocalWorkspaceReadFileParams } from "./protocol.js";
import type { LocalWorkspaceGitStatusParams, LocalWorkspaceGitDiffParams, LocalWorkspaceGitComparisonRefsResult, LocalWorkspaceWorktreesParams, LocalWorkspaceWorktreesResult } from "./protocol.js";
import type { LocalWorkspaceFileMentionsParams, LocalWorkspaceFileMentionsResult } from "./protocol.js";
import type { ChatImageReadParams, ChatImageReadResult } from "./protocol.js";
import type { LocalReviews, LocalReviewParams, LocalTurnStartParams, LocalTurnInterruptParams, LocalThreadHistoryParams, LocalThreadHistoryResult, CheckoutListFilesResult, CheckoutReadFileResult } from "./protocol.js";
import type { BYOKPreference, BYOKPreferencesUpdateRequest, BYOKResolution, BYOKResolveRequest } from "@repo/shared-types";
import type { DiffContent, GitBranchMutationResult, GitPullRequestMutationResult, GitPushMutationResult, GitStatusResponse } from "@repo/shared-types";
import type { BYOKCredential, BYOKCredentialConnectRequest, BYOKCredentialUpdateRequest, BYOKCredentialValidateRequest, BYOKCredentialValidateResponse } from "@repo/shared-types";
import type { BYOKDiscoveredProviderModelsQuery, BYOKDiscoveredProviderModelsResponse, BYOKDiscoveredProviderModelsRefreshResponse, NormalizedProviderError, ProviderRegistryEntry } from "@repo/shared-types";
import type { HostedWorkspaceConfiguration, HostedWorkspaceConfigurationReadRequest, HostedWorkspaceConfigurationUpdateRequest } from "@repo/platform-protocol";
import type { HostedWorkspaceListResponse, HostedWorkspaceSelection, HostedWorkspaceSelectRequest } from "@repo/platform-protocol";
import type {
  RepositoryBranchesRequest,
  RepositoryBranchesResponse,
  RepositoryContentsRequest,
  RepositoryContentsResult,
  RepositoryListRequest,
  RepositoryListResponse,
  RepositoryTreeRequest,
  RepositoryTreeResponse,
} from "@repo/platform-protocol";
import type { HostedSession, HostedSessionActivityReviewRequest, HostedSessionActivityReviewResponse, HostedSessionCreateRequest, HostedSessionPullRequestsResponse, HostedSessionReadReceipt, HostedSessionRenameRequest, HostedSessionWorkspaceContext, HostedSessionWorkspaceContextRequest, HostedSessionsResponse, TurnId, TurnScopeBootstrap } from "@repo/platform-protocol";
import type { ConversationHistoryRequest, ConversationHistoryResponse, AppServerError, LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import type {
  TurnAdmission,
  ChatRequestBody,
  HostedChatSubmissionResult,
  InterruptSubagentParams,
  MessageSubagentParams,
  InterruptSubagentResult,
  MessageSubagentResult,
  TurnPermissionsParams,
  CompactTurnRequest,
  TurnPermissionsResult,
  CompactTurnResponse,
  InterruptTurnResponse,
  GetTurnDiffRequest,
  GetTurnDiffResponse,
  CommitTurnArtifactRequest,
  CommitTurnArtifactResponse,
  ReadTurnArtifactCommitRequest,
  ReadTurnArtifactCommitResponse,
  LifecycleEvent,
  ReplayLifecycleEventsRequest,
  ReplayLifecycleEventsResponse,
  ReadLifecycleEventChunkRequest,
  ReadLifecycleEventChunkResponse,
  SubmitLifecycleApprovalRequest,
  SubmitUserInputResponseRequest,
  ThreadInputCommand,
} from "@repo/platform-protocol";
import {
  APP_SERVER_PROTOCOL_VERSION,
  AppServerMethodSchema,
  AppServerErrorSchema,
  AppServerProviderErrorSchema,
  AppServerRequestSchema,
  AppServerResponseSchema,
  type AppServerMethod,
  type ReviewedHandoffResult,
  type SidebarResult,
  type AppServerRequest,
  type AppServerResponse,
} from "./protocol.js";
import { LocalPersistenceError } from "@repo/event-store/errors";
import { initializeAppServer } from "./handshake.js";
import type { LocalThreadService } from "./local-threads.js";
import { LocalThreadActivityConflictError } from "./local-thread-activity-error.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import type { LocalProviderService, ProviderConfiguration } from "./local-providers.js";
import type { EditArtifactDiffResponse, PromptArtifactReviewSource } from "@repo/shared-types";

export type AppServerComposition = {
  localSkills?: (params: LocalSkillsParams) => Promise<LocalSkillsResult>;
  harnessTeam?: {
    snapshot?(input: HarnessTeamSnapshotRequest): Promise<HarnessTeamSnapshot>;
    detail?(input: HarnessTeamDetailRequest): Promise<HarnessTeamDetail>;
    read(scope: HarnessTeamRead): Promise<HarnessTeamResponse>;
    command(input: HarnessTeamRequest): Promise<HarnessTeamResponse>;
  };
  harnessOperations?: HarnessOperations;
  environment: "local" | "hosted";
  serverId: string;
  serverVersion: string;
  environmentId?: string | null;
  workspaceService?: LocalWorkspaceService;
  localWorkspaceFilesService?: {
    fileMentions?(params: LocalWorkspaceFileMentionsParams): Promise<LocalWorkspaceFileMentionsResult>;
    listFiles(params: LocalWorkspaceListFilesParams): Promise<LocalWorkspaceListFilesResult>;
    readFile(params: LocalWorkspaceReadFileParams): Promise<CheckoutReadFileResult>;
  };
  localWorkspaceGitReadsService?: {
    status(params: LocalWorkspaceGitStatusParams): Promise<GitStatusResponse>;
    comparisonRefs?(params: Extract<AppServerRequest, { method: "git/comparisonRefs" }>["params"]): Promise<LocalWorkspaceGitComparisonRefsResult>;
    diff(params: LocalWorkspaceGitDiffParams): Promise<DiffContent>;
    listWorktrees?(params: LocalWorkspaceWorktreesParams): Promise<LocalWorkspaceWorktreesResult>;
  };
  localChatMediaService?: {
    readImage(params: ChatImageReadParams): Promise<ChatImageReadResult>;
  };
  hostedChatMediaService?: {
    readImage(params: Extract<ChatImageReadParams, { sessionId: string }>): Promise<ChatImageReadResult>;
  };
  hostedWorkspaceService?: {
    personalSkills(params: PersonalSkillRequest): Promise<PersonalSkillResult>;
    readConfiguration(params: HostedWorkspaceConfigurationReadRequest): Promise<HostedWorkspaceConfiguration>;
    updateConfiguration(params: HostedWorkspaceConfigurationUpdateRequest): Promise<HostedWorkspaceConfiguration>;
    list(): Promise<HostedWorkspaceListResponse>;
    select(params: HostedWorkspaceSelectRequest): Promise<{ selection: HostedWorkspaceSelection }>;
  };
  hostedRepositoryReadService?: {
    list(params: RepositoryListRequest): Promise<RepositoryListResponse>;
    branches(params: RepositoryBranchesRequest): Promise<RepositoryBranchesResponse>;
    tree(params: RepositoryTreeRequest): Promise<RepositoryTreeResponse>;
    contents(params: RepositoryContentsRequest): Promise<RepositoryContentsResult>;
  };
  threadService?: LocalThreadService;
  localTurnService?: {
    supportsFolderPlan?(): boolean;
    getConfigurationOptions(): LocalTurnConfigurationOptions;
    startTurn(params: LocalTurnStartParams): Promise<TurnAdmission>;
    getTurn(turnId: TurnId): Promise<TurnAdmission>;
    readHistory(params: LocalThreadHistoryParams): Promise<LocalThreadHistoryResult>;
    turnPermissions(params: TurnPermissionsParams): Promise<TurnPermissionsResult>;
    reviews(params: LocalReviewParams): Promise<LocalReviews>;
    interruptTurn(params: LocalTurnInterruptParams): Promise<InterruptTurnResponse>;
    submitLifecycleApproval(params: SubmitLifecycleApprovalRequest): Promise<LifecycleEvent>;
    submitUserInputResponse(params: SubmitUserInputResponseRequest): Promise<LifecycleEvent>;
  };
  providerService?: LocalProviderService;
  hostedProviderDiscoveryService?: {
    catalog(runId?: string): Promise<{ providers: ProviderRegistryEntry[] }>;
    models(runId: string | undefined, providerId: string, query?: BYOKDiscoveredProviderModelsQuery): Promise<BYOKDiscoveredProviderModelsResponse>;
    refresh(runId: string | undefined, providerId: string): Promise<BYOKDiscoveredProviderModelsRefreshResponse>;
  };
  hostedProviderCredentialService?: {
    list(runId: string | undefined): Promise<BYOKCredential[]>;
    connect(runId: string | undefined, request: BYOKCredentialConnectRequest): Promise<BYOKCredential>;
    update(runId: string | undefined, credentialId: string, request: BYOKCredentialUpdateRequest): Promise<BYOKCredential>;
    disconnect(runId: string | undefined, credentialId: string): Promise<void>;
    validate(runId: string | undefined, credentialId: string, request: BYOKCredentialValidateRequest): Promise<BYOKCredentialValidateResponse>;
  };
  localProviderPreferenceService?: {
    read(runId: string | undefined, scope?: LocalProviderPreferenceScope): Promise<BYOKPreference>;
    update(runId: string | undefined, request: BYOKPreferencesUpdateRequest, scope?: LocalProviderPreferenceScope): Promise<BYOKPreference>;
    readModelVisibility(scope?: LocalProviderPreferenceScope): Promise<Record<string, string[]>>;
    setProviderVisibleModels(providerId: string, modelIds: string[], scope?: LocalProviderPreferenceScope): Promise<Record<string, string[]>>;
  };
  hostedProviderPreferenceService?: {
    read(runId: string | undefined): Promise<BYOKPreference>;
    update(runId: string | undefined, request: BYOKPreferencesUpdateRequest): Promise<BYOKPreference>;
    resolve(runId: string | undefined, request: BYOKResolveRequest): Promise<BYOKResolution>;
  };
  providerConfiguration?: ProviderConfiguration;
  sessionMetadataService?: {
    sidebar(params: Extract<AppServerRequest, { method: "sidebar/preferences" }>["params"]): Promise<SidebarResult>;
    reviewedHandoffs(params: Extract<AppServerRequest, { method: "handoff/reviewed" }>["params"]): Promise<ReviewedHandoffResult>;
    list(params?: { includeActivity?: boolean; includeActivityContext?: boolean }): Promise<HostedSessionsResponse>;
    listArchived(): Promise<{ sessions: HostedSession[] }>;
    readReceipt(params: { sessionId: string; terminalTurnId: TurnId }): Promise<HostedSessionReadReceipt>;
    setActivityReview(params: HostedSessionActivityReviewRequest): Promise<HostedSessionActivityReviewResponse>;
    workspaceContext(params: HostedSessionWorkspaceContextRequest): Promise<HostedSessionWorkspaceContext>;
    create(params: HostedSessionCreateRequest): Promise<{ session: HostedSession }>;
    rename(params: HostedSessionRenameRequest): Promise<{ session: HostedSession }>;
    pin(sessionId: string): Promise<{ session: HostedSession }>;
    unpin(sessionId: string): Promise<{ session: HostedSession }>;
    archive(sessionId: string): Promise<{ session: HostedSession }>;
    unarchive(sessionId: string): Promise<{ session: HostedSession }>;
  deleteArchived(sessionId: string): Promise<{ deleted: true }>;
  };
  conversationHistoryService?: {
    readPage(params: ConversationHistoryRequest): Promise<ConversationHistoryResponse>;
  };
  hostedSessionPullRequestService?: {
    read(sessionId: string, includePublishedTurn?: boolean): Promise<HostedSessionPullRequestsResponse>;
  };
  hostedTurnScopeService?: {
    reserve(params: Extract<AppServerRequest, { method: "turn/reserve" }>['params']): Promise<TurnScopeBootstrap>;
    read(params: Extract<AppServerRequest, { method: "turn/scope" }>['params']): Promise<TurnScopeBootstrap>;
  };
  hostedChatSubmissionService?: {
    execute(params: ChatRequestBody): Promise<HostedChatSubmissionResult>;
  };
  hostedTurnCommandsService?: {
    interruptTurn(params: Extract<Extract<AppServerRequest, { method: "turn/interrupt" }>["params"], { sessionId: string }>): Promise<InterruptTurnResponse>;
  };
  hostedThreadInputOperationsService?: {
    execute(command: ThreadInputCommand): Promise<AppServerMethodOutcome>;
  };
  localSubagentGraphReadsService?: Pick<LocalSubagentGraphReads, "readGraph" | "readRequests" | "replayLifecycleEvents" | "readLifecycleEventChunk">;
  localLifecycleReplayService?: {
    replayLifecycleEvents(params: ReplayLifecycleEventsRequest): Promise<ReplayLifecycleEventsResponse>;
    readLifecycleEventChunk?(params: ReadLifecycleEventChunkRequest): Promise<ReadLifecycleEventChunkResponse>;
  };
  hostedLifecycleOperationsService?: {
    replayLifecycleEvents(params: ReplayLifecycleEventsRequest): Promise<ReplayLifecycleEventsResponse>;
    getTurnDiff(params: GetTurnDiffRequest): Promise<GetTurnDiffResponse>;
    submitLifecycleApproval(params: SubmitLifecycleApprovalRequest): Promise<LifecycleEvent>;
    submitUserInputResponse(params: SubmitUserInputResponseRequest): Promise<LifecycleEvent>;
    turnPermissions(params: TurnPermissionsParams): Promise<TurnPermissionsResult>;
    interruptSubagent(params: InterruptSubagentParams): Promise<InterruptSubagentResult>;
    messageSubagent(params: MessageSubagentParams): Promise<MessageSubagentResult>;
    compactTurn(params: CompactTurnRequest): Promise<CompactTurnResponse>;
  };
  hostedEditArtifactReadsService?: {
    reviewLatest(params: Extract<AppServerRequest, { method: "artifact/reviewLatest" }>["params"]): Promise<ArtifactReviewLookupResult>;
    reviewByMessage(params: Extract<AppServerRequest, { method: "artifact/reviewByMessage" }>["params"]): Promise<ArtifactReviewLookupResult>;
    diff(params: Extract<AppServerRequest, { method: "artifact/diff" }>["params"]): Promise<EditArtifactDiffResponse>;
  };
  inspectCheckout?: (params: Extract<AppServerRequest, { method: "checkout/inspect" }>["params"]) =>
    Promise<import("@repo/platform-protocol").CloudInspectionResult>;
  hostedCheckoutReadsService?: {
    listFiles(params: Extract<AppServerRequest, { method: "checkout/listFiles" }>["params"]): Promise<CheckoutListFilesResult>;
    readFile(params: Extract<AppServerRequest, { method: "checkout/readFile" }>["params"]): Promise<CheckoutReadFileResult>;
  };
  localTurnArtifactReadsService?: {
    getTurnDiff(params: GetTurnDiffRequest): Promise<GetTurnDiffResponse>;
  };
  localTurnArtifactCommitService?: {
    commitTurnArtifact(request: CommitTurnArtifactRequest): Promise<CommitTurnArtifactResponse>;
    readTurnArtifactCommit?(request: ReadTurnArtifactCommitRequest): Promise<ReadTurnArtifactCommitResponse>;
  };
  hostedGitOperationsService?: {
    status(params: Extract<Extract<AppServerRequest, { method: "git/status" }>['params'], { runId: string }>): Promise<GitStatusResponse>;
    diff(params: Extract<Extract<AppServerRequest, { method: "git/diff" }>['params'], { runId: string }>): Promise<DiffContent>;
    stage(params: Extract<AppServerRequest, { method: "git/stage" }>['params']): Promise<{ success: true }>;
    commit(params: Extract<AppServerRequest, { method: "git/commit" }>['params']): Promise<{ success: true }>;
    branch(params: Extract<AppServerRequest, { method: "git/branch" }>['params']): Promise<GitBranchMutationResult>;
    push(params: Extract<AppServerRequest, { method: "git/push" }>['params']): Promise<GitPushMutationResult>;
    pullRequest(params: Extract<AppServerRequest, { method: "git/pullRequest" }>['params']): Promise<GitPullRequestMutationResult>;
  };
  hostedSavedCommitService?: {
    target(params: HostedSavedCommitTargetRequest): Promise<HostedSavedCommitTarget>;
    commit(params: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
    lookup(params: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
    publishWorkspaceDraft?(params: HostedWorkspaceDraftRequest): Promise<HostedSavedPublicationResult>;
    publish(params: HostedSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
    recover?(params: HostedSavedCommitRecoveryRequest): Promise<HostedSavedCommitRecoveryResult>;
    publishRecovered?(params: HostedRecoveredSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
  };
  hostedCodeArtifactReadsService?: {
    codeContent(params: Extract<AppServerRequest, { method: "artifact/codeContent" }>["params"]): Promise<{ content: string }>;
  };
};

export type ArtifactReviewLookupResult = {
  source: PromptArtifactReviewSource | null;
  status: 200 | 204;
};

/** A composed owner can preserve an explicit domain failure at the validated boundary. */
export class AppServerOperationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: AppServerError["code"],
    message: string,
    readonly operationCode?: string,
    readonly retryable?: boolean,
    readonly correlationId?: string,
    readonly metadata?: Record<string, unknown>,
    readonly responseHeaders?: Record<string, string>,
  ) { super(message); }
}

/** Internal composition result for operations whose existing HTTP status is meaningful. */
export class AppServerMethodOutcome {
  constructor(
    readonly statusCode: number,
    readonly result: unknown,
  ) {}
}

/** Preserves the existing provider error contract across hosted dispatch. */
export class AppServerProviderOperationError extends Error {
  constructor(readonly statusCode: number, readonly providerError: NormalizedProviderError) {
    super(providerError.message);
  }
}

export type AppServerHttpInput = {
  method: string;
  path: string;
  host?: string;
  origin?: string;
  authorization?: string;
  contentType?: string;
  rawBody: string;
};

export type AppServerHttpResult = {
  statusCode: number;
  headers: Record<string, string>;
  payload: unknown;
};

export type AppServerHttpBoundary = Pick<
  AppServerHttpInput,
  "method" | "path" | "host" | "origin" | "authorization" | "contentType"
>;

const JSON_HEADERS = { "content-type": "application/json" };

/** Validates transport security, parses the envelope, and explicitly dispatches one request. */
export async function handleAppServerHttpRequest(
  input: AppServerHttpInput,
  composition: AppServerComposition & { credential?: string },
): Promise<AppServerHttpResult> {
  const boundaryFailure = validateAppServerHttpBoundary(input, composition);
  if (boundaryFailure) return boundaryFailure;

  let body: unknown;
  try {
    body = JSON.parse(input.rawBody) as unknown;
  } catch {
    return genericError(400, "invalid_request", "App Server request is invalid");
  }

  const method = knownMethod(body);
  if (method && hasIncompatibleVersion(body)) {
    return methodError(
      method,
      409,
      "protocol_incompatible",
      "App Server protocol version is incompatible",
    );
  }

  const parsed = AppServerRequestSchema.safeParse(body);
  if (!parsed.success) {
    return method
      ? methodError(method, 400, "invalid_request", "App Server request is invalid")
      : genericError(400, "invalid_request", "App Server request is invalid");
  }

  const request = parsed.data;
  try {
    const dispatched = await dispatch(request, composition);
    const statusCode = dispatched instanceof AppServerMethodOutcome
      ? dispatched.statusCode
      : 200;
    const result = dispatched instanceof AppServerMethodOutcome
      ? dispatched.result
      : dispatched;
    const response = AppServerResponseSchema.parse({
      protocolVersion: APP_SERVER_PROTOCOL_VERSION,
      method: request.method,
      ok: true,
      result,
    });
    const subagentBudget = request.method === "thread/subagentGraph" ? LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES
      : request.method === "thread/subagentRequests" ? LOCAL_SUBAGENT_REQUESTS_MAX_RESPONSE_BYTES : null;
    if (subagentBudget !== null && appServerJsonByteLength(response) > subagentBudget) {
      throw new AppServerOperationError(503, "server_unavailable", "Local subagent page exceeds the supported response size");
    }
    if ((request.method === "thread/history" || request.method === "turn/lifecycleEvents" || request.method === "turn/lifecycleEventChunk" ||
        request.method === "turn/subagentLifecycleEvents" || request.method === "turn/subagentLifecycleEventChunk") &&
        appServerJsonByteLength(response) > APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES) {
      throw new AppServerOperationError(503, "server_unavailable",
        request.method === "thread/history" ? "History page exceeds the supported response size" : "Lifecycle response exceeds the supported response size",
        request.method === "thread/history" ? "history_page_too_large" : "lifecycle_response_too_large", false);
    }
    return { statusCode, headers: JSON_HEADERS, payload: response };
  } catch (error) {
    if (error instanceof AppServerProviderOperationError) {
      return {
        statusCode: error.statusCode, headers: JSON_HEADERS,
        payload: AppServerResponseSchema.parse({ protocolVersion: APP_SERVER_PROTOCOL_VERSION,
          method: request.method, ok: false,
          error: AppServerProviderErrorSchema.parse({ ...error.providerError, statusCode: error.statusCode }),
        }),
      };
    }
    if (error instanceof AppServerOperationError) {
      return methodError(request.method, error.statusCode, error.code, error.message,
        error.operationCode || error.retryable !== undefined || error.correlationId || error.metadata
          ? { statusCode: error.statusCode, ...(error.operationCode ? { operationCode: error.operationCode } : {}), ...(error.retryable !== undefined ? { retryable: error.retryable } : {}), ...(error.correlationId ? { correlationId: error.correlationId } : {}), ...(error.metadata ? { metadata: error.metadata } : {}) }
          : undefined,
        error.responseHeaders);
    }
    if (error instanceof LocalPersistenceError) {
      return methodError(
        request.method,
        503,
        "server_unavailable",
        "App Server storage is unavailable",
      );
    }
    return methodError(
      request.method,
      400,
      "invalid_request",
      errorMessage(request.method),
    );
  }
}

export function validateAppServerHttpBoundary(
  input: AppServerHttpBoundary,
  composition: Pick<AppServerComposition, "environment"> & { credential?: string },
): AppServerHttpResult | null {
  const local = composition.environment === "local";
  if (local && (!isLoopbackHost(input.host) || !isLoopbackOrigin(input.origin))) {
    return genericError(403, "unauthorized", "App Server accepts loopback requests only");
  }
  if (local && !isAuthorized(input.authorization, composition.credential ?? "")) {
    return genericError(401, "unauthorized", "App Server credential is invalid");
  }
  if (input.method.toUpperCase() !== "POST" || input.path !== "/app-server/request") {
    return genericError(404, "invalid_request", "App Server route not found");
  }
  if (input.contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return genericError(400, "invalid_request", "App Server request content type is invalid");
  }
  return null;
}

async function selectHarness(
  operations: HarnessOperations,
  request: HarnessSelectRequest,
  placement: AppServerComposition["environment"],
) {
  const { selection, expectedRevision, clientCommandId, ...scope } = request;
  const validate = (value: unknown) => {
    const result = HarnessSelectionResponseSchema.safeParse(value);
    if (!result.success || result.data.environmentId !== scope.environmentId ||
        result.data.workspaceId !== scope.workspaceId || result.data.sessionId !== scope.sessionId ||
        result.data.threadId !== scope.threadId)
      throw new AppServerOperationError(503, "server_unavailable", "Harness selection scope could not be verified");
    return result.data;
  };
  if (decideHarnessTransition(null, selection, placement) === "reject")
    throw new AppServerOperationError(503, "server_unavailable", "Antigravity account selection requires a hosted workspace");
  const current = validate(await operations.readSelection(scope));
  // An older revision can be an exact retry. Only the writer may resolve its
  // command receipt or reject a stale CAS. Never compare it to a later binding.
  const previous = current.revision === expectedRevision ? current.selection : null;
  const transition = decideHarnessTransition(previous, selection, placement);
  if (transition === "reject")
    throw new AppServerOperationError(409, "invalid_request", "Unsupported harness selection transition");
  // Handoff is configuration only. The command carries no history, approval,
  // external session or credential. Even reuse must obtain a durable receipt.
  const receipt = validate(await operations.select({ ...scope, clientCommandId, expectedRevision,
    selection: transition === "reuse" ? previous : selection }));
  if (receipt.revision !== expectedRevision + 1 ||
      decideHarnessTransition(receipt.selection, selection, placement) !== "reuse")
    throw new AppServerOperationError(503, "server_unavailable", "Harness selection receipt does not match the command");
  return receipt;
}

async function dispatch(
  request: AppServerRequest,
  composition: AppServerComposition,
): Promise<unknown> {
  switch (request.method) {
    case "harness/connections/list": {
      if (!composition.harnessOperations?.listConnections ||
          (composition.environment !== "hosted" &&
            (request.params.providerId !== undefined || request.params.harness === "antigravity"))) {
        throw new AppServerOperationError(503, "server_unavailable", "Harness connection inventory is unavailable", undefined, false);
      }
      return composition.harnessOperations.listConnections(request.params);
    }
    case "harness/opencode-go/quota": {
      if (composition.environment !== "hosted" || !composition.harnessOperations?.checkOpenCodeGoQuota) {
        throw new AppServerOperationError(503, "server_unavailable", "OpenCode Go allowance is unavailable", undefined, false);
      }
      return composition.harnessOperations.checkOpenCodeGoQuota(request.params);
    }
    case "harness/setup": {
      if (request.params.harness === "antigravity" && composition.environment !== "hosted")
        throw new AppServerOperationError(503, "server_unavailable", "Antigravity account setup requires a hosted workspace");
      if (!composition.harnessOperations) throw new AppServerOperationError(503, "server_unavailable", "Harness metadata operations are unavailable", undefined, false);
      return composition.harnessOperations.setup(request.params);
    }
    case "harness/status": {
      if (!composition.harnessOperations) throw new AppServerOperationError(503, "server_unavailable", "Harness metadata operations are unavailable", undefined, false);
      return composition.harnessOperations.status(request.params);
    }
    case "harness/models": {
      if (!composition.harnessOperations) throw new AppServerOperationError(503, "server_unavailable", "Harness metadata operations are unavailable", undefined, false);
      return composition.harnessOperations.models(request.params);
    }
    case "harness/team/read":
    case "harness/team/command": {
      if (composition.environment !== "hosted" || !composition.harnessTeam)
        throw new AppServerOperationError(503, "server_unavailable", "Hosted harness teams are unavailable", undefined, false);
      const team = composition.harnessTeam;
      if (request.method === "harness/team/command") return team.command(request.params);
      if (!("view" in request.params)) return team.read(request.params);
      if (request.params.view === "snapshot" && team.snapshot) return team.snapshot(request.params);
      if (request.params.view === "detail" && team.detail) return team.detail(request.params);
      throw new AppServerOperationError(503, "server_unavailable", "Team view unavailable", undefined, false);
    }
    case "harness/generate": {
      if (composition.environment !== "hosted" || !composition.harnessOperations?.generate)
        throw new AppServerOperationError(503, "server_unavailable", "Cloud agent drafts are unavailable", undefined, false);
      return composition.harnessOperations.generate(request.params);
    }
    case "harness/selection/read": {
      if (!composition.harnessOperations) throw new AppServerOperationError(503, "server_unavailable", "Harness metadata operations are unavailable", undefined, false);
      return composition.harnessOperations.readSelection(request.params);
    }
    case "harness/selection/select": {
      if (!composition.harnessOperations) throw new AppServerOperationError(503, "server_unavailable", "Harness metadata operations are unavailable", undefined, false);
      return selectHarness(composition.harnessOperations, request.params, composition.environment);
    }
    case "repository/list": {
      if (!composition.hostedRepositoryReadService) throw new Error("unsupported");
      return composition.hostedRepositoryReadService.list(request.params);
    }
    case "repository/branches": {
      if (!composition.hostedRepositoryReadService) throw new Error("unsupported");
      return composition.hostedRepositoryReadService.branches(request.params);
    }
    case "repository/tree": {
      if (!composition.hostedRepositoryReadService) throw new Error("unsupported");
      return composition.hostedRepositoryReadService.tree(request.params);
    }
    case "repository/contents": {
      if (!composition.hostedRepositoryReadService) throw new Error("unsupported");
      return composition.hostedRepositoryReadService.contents(request.params);
    }
    case "session/list": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      const result = await composition.sessionMetadataService.list(request.params);
      return request.params.includeDispatch ? result : { ...result, sessions: result.sessions.map(withoutDispatch) };
    }
    case "session/archived": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      const result = await composition.sessionMetadataService.listArchived();
      return request.params.includeDispatch ? result : { ...result, sessions: result.sessions.map(withoutDispatch) };
    }
    case "session/readReceipt": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.readReceipt(request.params);
    }
    case "session/activityReview": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.setActivityReview(request.params);
    }
    case "session/workspaceContext": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.workspaceContext(request.params);
    }
    case "session/pullRequests": {
      if (!composition.hostedSessionPullRequestService) throw new Error("unsupported");
      return composition.hostedSessionPullRequestService.read(request.params.sessionId, request.params.includePublishedTurn);
    }
    case "turn/start": {
      if (composition.environment !== "local" || !composition.localTurnService) throw new Error("unsupported");
      return { admission: await composition.localTurnService.startTurn(request.params) };
    }
    case "turn/get": {
      if (composition.environment !== "local" || !composition.localTurnService) throw new Error("unsupported");
      return { admission: await composition.localTurnService.getTurn(request.params.turnId) };
    }
    case "thread/history": {
      if (composition.environment !== "local" || !composition.localTurnService) throw new Error("unsupported");
      return composition.localTurnService.readHistory(request.params);
    }
    case "turn/reserve": {
      if (!composition.hostedTurnScopeService) throw new Error("unsupported");
      return composition.hostedTurnScopeService.reserve(request.params);
    }
    case "turn/submit": {
      if (!composition.hostedChatSubmissionService) throw new Error("unsupported");
      const result = await composition.hostedChatSubmissionService.execute(request.params);
      return new AppServerMethodOutcome(result.runtimeStatus, result);
    }
    case "turn/scope": {
      if (!composition.hostedTurnScopeService) throw new Error("unsupported");
      return composition.hostedTurnScopeService.read(request.params);
    }
    case "turn/reviews":
      if (composition.environment !== "local" || !composition.localTurnService) throw new Error("unsupported");
      return composition.localTurnService.reviews(request.params);
    case "turn/interrupt": {
      if (composition.environment === "local") {
        if (!composition.localTurnService || typeof request.params.sessionId === "string") throw new Error("unsupported");
        return composition.localTurnService.interruptTurn(request.params);
      }
      if (typeof request.params.sessionId !== "string") {
        throw new AppServerOperationError(400, "invalid_request", "Hosted interruption requires its session scope");
      }
      if (!composition.hostedTurnCommandsService) throw new Error("unsupported");
      return composition.hostedTurnCommandsService.interruptTurn(request.params);
    }
    case "turn/steer":
    case "turn/resume":
    case "thread/input/enqueue":
    case "thread/input/list":
    case "thread/input/update":
    case "thread/input/remove":
    case "thread/input/steer":
    case "thread/input/start": {
      if (!composition.hostedThreadInputOperationsService) throw new Error("unsupported");
      return composition.hostedThreadInputOperationsService.execute(request.params);
    }
    case "thread/subagentGraph": {
      if (composition.environment !== "local" || !composition.localSubagentGraphReadsService) throw new Error("unsupported");
      return composition.localSubagentGraphReadsService.readGraph(request.params);
    }
    case "thread/subagentRequests": {
      if (composition.environment !== "local" || !composition.localSubagentGraphReadsService) throw new Error("unsupported");
      return composition.localSubagentGraphReadsService.readRequests(request.params);
    }
    case "turn/lifecycleEvents": {
      if (composition.environment === "local") {
        if (!composition.localLifecycleReplayService) throw new Error("unsupported");
        return composition.localLifecycleReplayService.replayLifecycleEvents(request.params);
      }
      if (!composition.hostedLifecycleOperationsService) throw new Error("unsupported");
      return composition.hostedLifecycleOperationsService.replayLifecycleEvents(request.params);
    }
    case "turn/subagentLifecycleEvents": {
      if (composition.environment !== "local" || !composition.localSubagentGraphReadsService) throw new Error("unsupported");
      return composition.localSubagentGraphReadsService.replayLifecycleEvents(request.params);
    }
    case "turn/subagentLifecycleEventChunk": {
      if (composition.environment !== "local" || !composition.localSubagentGraphReadsService) throw new Error("unsupported");
      return composition.localSubagentGraphReadsService.readLifecycleEventChunk(request.params);
    }
    case "turn/lifecycleEventChunk": {
      if (composition.environment !== "local") {
        throw new AppServerOperationError(400, "invalid_request", "Lifecycle event byte reads require a local environment", undefined, false);
      }
      if (!composition.localLifecycleReplayService?.readLifecycleEventChunk) {
        throw new AppServerOperationError(503, "server_unavailable", "Lifecycle event byte reads are unavailable", undefined, false);
      }
      return composition.localLifecycleReplayService.readLifecycleEventChunk(request.params);
    }
    case "turn/diff": {
      if (composition.environment === "local") {
        if (!composition.localTurnArtifactReadsService) {
          throw new AppServerOperationError(503, "server_unavailable", "Saved turn review is unavailable", undefined, false);
        }
        return composition.localTurnArtifactReadsService.getTurnDiff(request.params);
      }
      if (!composition.hostedLifecycleOperationsService) throw new Error("unsupported");
      return composition.hostedLifecycleOperationsService.getTurnDiff(request.params);
    }
    case "turn/approval": {
      if (composition.environment === "local") {
        if (!composition.localTurnService) throw new Error("unsupported");
        return composition.localTurnService.submitLifecycleApproval(request.params);
      }
      if (!composition.hostedLifecycleOperationsService) throw new Error("unsupported");
      return composition.hostedLifecycleOperationsService.submitLifecycleApproval(request.params);
    }
    case "turn/userInput": {
      const service = composition.environment === "local"
        ? composition.localTurnService : composition.hostedLifecycleOperationsService;
      if (!service) throw new Error("unsupported");
      return service.submitUserInputResponse(request.params);
    }
    case "turn/permissions": {
      const local = composition.environment === "local";
      const service = local ? composition.localTurnService : composition.hostedLifecycleOperationsService;
      if (!service || local !== (request.params.sessionId === undefined)) throw new Error("unsupported");
      return service.turnPermissions(request.params);
    }
    case "turn/messageSubagent":
    case "turn/interruptSubagent": {
      const service = composition.hostedLifecycleOperationsService;
      if (composition.environment === "local" || !service) throw new Error("unsupported");
      return request.method === "turn/messageSubagent"
        ? service.messageSubagent(request.params)
        : service.interruptSubagent(request.params);
    }
    case "turn/compact": {
      if (!composition.hostedLifecycleOperationsService) throw new Error("unsupported");
      return composition.hostedLifecycleOperationsService.compactTurn(request.params);
    }
    case "artifact/reviewLatest": {
      if (!composition.hostedEditArtifactReadsService) throw new Error("unsupported");
      return composition.hostedEditArtifactReadsService.reviewLatest(request.params);
    }
    case "artifact/reviewByMessage": {
      if (!composition.hostedEditArtifactReadsService) throw new Error("unsupported");
      return composition.hostedEditArtifactReadsService.reviewByMessage(request.params);
    }
    case "artifact/diff": {
      if (!composition.hostedEditArtifactReadsService) throw new Error("unsupported");
      return composition.hostedEditArtifactReadsService.diff(request.params);
    }
    case "checkout/inspect": {
      if (!composition.inspectCheckout) throw new Error("unsupported");
      return composition.inspectCheckout(request.params);
    }
    case "checkout/listFiles": {
      if (!composition.hostedCheckoutReadsService) throw new Error("unsupported");
      return composition.hostedCheckoutReadsService.listFiles(request.params);
    }
    case "checkout/readFile": {
      if (!composition.hostedCheckoutReadsService) throw new Error("unsupported");
      return composition.hostedCheckoutReadsService.readFile(request.params);
    }
    case "git/comparisonRefs": {
      if (composition.environment !== "local" || !composition.localWorkspaceGitReadsService?.comparisonRefs) {
        throw new AppServerOperationError(503, "server_unavailable", "Local comparison refs are unavailable", "local_workspace_git_unavailable", false);
      }
      return composition.localWorkspaceGitReadsService.comparisonRefs(request.params);
    }
    case "git/status": {
      if ("workspaceId" in request.params) {
        if (composition.environment !== "local") {
          throw new AppServerOperationError(400, "invalid_request", "Workspace-scoped Git status requires a local environment", "git_scope_invalid", false);
        }
        if (!composition.localWorkspaceGitReadsService) {
          throw new AppServerOperationError(503, "server_unavailable", "Local workspace Git reads are unavailable", "local_workspace_git_unavailable", false);
        }
        return composition.localWorkspaceGitReadsService.status(request.params);
      }
      if (composition.environment !== "hosted") {
        throw new AppServerOperationError(400, "invalid_request", "Run-scoped Git status requires a hosted environment", "git_scope_invalid", false);
      }
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.status(request.params);
    }
    case "git/diff": {
      if ("workspaceId" in request.params) {
        if (composition.environment !== "local") {
          throw new AppServerOperationError(400, "invalid_request", "Workspace-scoped Git diff requires a local environment", "git_scope_invalid", false);
        }
        if (!composition.localWorkspaceGitReadsService) {
          throw new AppServerOperationError(503, "server_unavailable", "Local workspace Git reads are unavailable", "local_workspace_git_unavailable", false);
        }
        return composition.localWorkspaceGitReadsService.diff(request.params);
      }
      if (composition.environment !== "hosted") {
        throw new AppServerOperationError(400, "invalid_request", "Run-scoped Git diff requires a hosted environment", "git_scope_invalid", false);
      }
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.diff(request.params);
    }
    case "git/stage": {
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.stage(request.params);
    }
    case "git/commitTurnArtifact": {
      if (composition.environment !== "local" || !composition.localTurnArtifactCommitService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local Turn artifact commits are unavailable", undefined, false);
      }
      return composition.localTurnArtifactCommitService.commitTurnArtifact(request.params);
    }
    case "git/hostedSavedCommitTarget":
    case "git/commitHostedSavedArtifact":
    case "git/lookupHostedSavedCommit":
    case "git/publishHostedWorkspaceDraft":
    case "git/publishHostedSavedArtifact": {
      const service = composition.environment === "hosted" ? composition.hostedSavedCommitService : undefined;
      if (!service) throw new AppServerOperationError(503, "server_unavailable", "Cloud saved commit is unavailable.", undefined, false);
      if (request.method === "git/hostedSavedCommitTarget") return service.target(request.params);
      if (request.method === "git/commitHostedSavedArtifact") return service.commit(request.params);
      if (request.method === "git/publishHostedWorkspaceDraft") {
        if (!service.publishWorkspaceDraft) throw new Error("unsupported");
        return service.publishWorkspaceDraft(request.params);
      }
      if (request.method === "git/publishHostedSavedArtifact") return service.publish(request.params);
      return service.lookup(request.params);
    }
    case "git/recoverHostedSavedCommit":
    case "git/publishRecoveredHostedSavedArtifact": {
      const service = composition.environment === "hosted" ? composition.hostedSavedCommitService : undefined;
      if (request.method === "git/recoverHostedSavedCommit" && service?.recover)
        return service.recover(request.params);
      if (request.method === "git/publishRecoveredHostedSavedArtifact" && service?.publishRecovered)
        return service.publishRecovered(request.params);
      throw new AppServerOperationError(503, "server_unavailable", "Cloud saved commit recovery is unavailable.", undefined, false);
    }
    case "git/readTurnArtifactCommit": {
      const commits = composition.localTurnArtifactCommitService;
      if (composition.environment !== "local" || !commits?.readTurnArtifactCommit)
        throw new AppServerOperationError(503, "server_unavailable", "Local saved commit recovery is unavailable");
      return commits.readTurnArtifactCommit(request.params);
    }
    case "git/commit": {
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.commit(request.params);
    }
    case "git/branch": {
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.branch(request.params);
    }
    case "git/push": {
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.push(request.params);
    }
    case "git/pullRequest": {
      if (!composition.hostedGitOperationsService) throw new Error("unsupported");
      return composition.hostedGitOperationsService.pullRequest(request.params);
    }
    case "artifact/codeContent": {
      if (!composition.hostedCodeArtifactReadsService) throw new Error("unsupported");
      return composition.hostedCodeArtifactReadsService.codeContent(request.params);
    }
    case "session/create": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.create(request.params);
    }
    case "session/rename": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.rename(request.params);
    }
    case "handoff/reviewed": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.reviewedHandoffs(request.params);
    }
    case "sidebar/preferences": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.sidebar(request.params);
    }
    case "session/pin": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.pin(request.params.sessionId);
    }
    case "session/unpin": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.unpin(request.params.sessionId);
    }
    case "session/archive": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.archive(request.params.sessionId);
    }
    case "session/unarchive": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.unarchive(request.params.sessionId);
    }
    case "session/delete": {
      if (!composition.sessionMetadataService) throw new Error("unsupported");
      return composition.sessionMetadataService.deleteArchived(request.params.sessionId);
    }
    case "session/history": {
      if (!composition.conversationHistoryService) throw new Error("unsupported");
      return composition.conversationHistoryService.readPage(request.params);
    }
    case "initialize": {
      const result = initializeAppServer(
        {
          protocolVersion: request.protocolVersion,
          client: request.params.client,
          requestedCapabilities: request.params.requestedCapabilities,
        },
        {
          environment: composition.environment,
          serverId: composition.serverId,
          serverVersion: composition.serverVersion,
          environmentId: composition.environmentId,
          localWorkspaceFilesAvailable: Boolean(composition.localWorkspaceFilesService),
          localWorkspaceGitReadsAvailable: Boolean(composition.localWorkspaceGitReadsService),
          localWorkspaceWorktreesAvailable: Boolean(composition.localWorkspaceGitReadsService?.listWorktrees),
          localTurnExecutionAvailable: Boolean(composition.localTurnService),
          localThreadInputsAvailable: Boolean(composition.hostedThreadInputOperationsService),
          localFolderPlanAvailable: composition.localTurnService?.supportsFolderPlan?.(),
          localTurnConfiguration: composition.localTurnService?.getConfigurationOptions(),
          localSavedReviewAvailable: Boolean(composition.localTurnArtifactReadsService),
          localSavedCommitAvailable: Boolean(composition.localTurnArtifactCommitService),
        },
      );
      if (result.statusCode !== 200) throw new Error("initialize failed");
      return result.payload;
    }
    case "workspace/configuration/read": {
      if (!composition.hostedWorkspaceService) throw new Error("unsupported");
      return composition.hostedWorkspaceService.readConfiguration(request.params);
    }
    case "workspace/configuration/update": {
      if (!composition.hostedWorkspaceService) throw new Error("unsupported");
      return composition.hostedWorkspaceService.updateConfiguration(request.params);
    }
    case "workspace/list": {
      if (!composition.hostedWorkspaceService) throw new Error("unsupported");
      return composition.hostedWorkspaceService.list();
    }
    case "workspace/select": {
      if (!composition.hostedWorkspaceService) throw new Error("unsupported");
      return composition.hostedWorkspaceService.select(request.params);
    }
    case "workspace/listFiles": {
      if (composition.environment !== "local" || !composition.localWorkspaceFilesService) {
        throw new AppServerOperationError(503, "server_unavailable", "Grant-scoped workspace reads are unavailable");
      }
      return composition.localWorkspaceFilesService.listFiles(request.params);
    }
    case "account/skills": {
      if (!composition.hostedWorkspaceService) throw new Error("unsupported");
      return composition.hostedWorkspaceService.personalSkills(request.params);
    }
    case "workspace/skills": {
      if (composition.environment !== "local" || !composition.localSkills) {
        throw new AppServerOperationError(503, "server_unavailable", "Local skills are unavailable", undefined, false);
      }
      return composition.localSkills(request.params);
    }
    case "workspace/fileMentions": {
      if (composition.environment !== "local" || !composition.localWorkspaceFilesService?.fileMentions) {
        throw new AppServerOperationError(503, "server_unavailable", "Workspace file suggestions are unavailable", undefined, false);
      }
      return composition.localWorkspaceFilesService.fileMentions(request.params);
    }
    case "media/readImage": {
      if ("turnId" in request.params) {
        if (composition.environment !== "local") {
          throw new AppServerOperationError(400, "invalid_request", "Turn-scoped image reads require a local environment", undefined, false);
        }
        if (!composition.localChatMediaService) {
          throw new AppServerOperationError(503, "server_unavailable", "Local conversation images are unavailable", undefined, false);
        }
        return composition.localChatMediaService.readImage(request.params);
      }
      if (composition.environment !== "hosted") {
        throw new AppServerOperationError(400, "invalid_request", "Session-scoped image reads require a hosted environment", undefined, false);
      }
      if (!composition.hostedChatMediaService) {
        throw new AppServerOperationError(503, "server_unavailable", "Hosted conversation images are unavailable", undefined, false);
      }
      return composition.hostedChatMediaService.readImage(request.params);
    }
    case "workspace/readFile": {
      if (composition.environment !== "local" || !composition.localWorkspaceFilesService) {
        throw new AppServerOperationError(503, "server_unavailable", "Grant-scoped workspace reads are unavailable");
      }
      return composition.localWorkspaceFilesService.readFile(request.params);
    }
    case "workspace/localProjects": {
      if (composition.environment !== "local" || !composition.workspaceService || !composition.threadService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local project navigation is unavailable");
      }
      const threads = await composition.threadService.listProjectMetadata();
      const navigation = await composition.workspaceService.listProjects(threads.map((thread) => thread.workspaceId));
      const visible = new Set(navigation.projects.map((project) => project.workspaceId));
      return { ...navigation, threads: threads.filter((thread) => visible.has(thread.workspaceId)) };
    }
    case "workspace/localWorktrees": {
      const reads = composition.localWorkspaceGitReadsService;
      if (composition.environment !== "local" || !reads?.listWorktrees) {
        throw new AppServerOperationError(503, "server_unavailable", "Local worktree inventory is unavailable");
      }
      return reads.listWorktrees(request.params);
    }
    case "workspace/forgetLocalProject": {
      if (composition.environment !== "local" || !composition.workspaceService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local project navigation is unavailable");
      }
      await composition.workspaceService.forgetProject(request.params.workspaceId);
      return { forgotten: true };
    }
    case "workspace/current": {
      if (!composition.workspaceService) throw new Error("unsupported");
      return { grant: await composition.workspaceService.getCurrent() };
    }
    case "workspace/grant": {
      if (!composition.workspaceService || !("path" in request.params)) {
        throw new Error("unsupported or unresolved selection token");
      }
      return { grant: await composition.workspaceService.grant({ path: request.params.path }) };
    }
    case "workspace/grants": {
      if (composition.environment !== "local" || !composition.workspaceService) throw new Error("unsupported");
      return { grants: await composition.workspaceService.list() };
    }
    case "workspace/selectGrant": {
      if (composition.environment !== "local" || !composition.workspaceService) throw new Error("unsupported");
      return { grant: await composition.workspaceService.select(request.params.workspaceId) };
    }
    case "workspace/revoke": {
      if (!composition.workspaceService) throw new Error("unsupported");
      await composition.workspaceService.revoke(request.params.workspaceId);
      return { revoked: true };
    }
    case "thread/list": {
      if (!composition.threadService) throw new Error("unsupported");
      return { threads: await composition.threadService.list() };
    }
    case "thread/create": {
      if (!composition.threadService) throw new Error("unsupported");
      return { thread: await composition.threadService.create(request.params) };
    }
    case "thread/get": {
      if (!composition.threadService) throw new Error("unsupported");
      return { thread: await composition.threadService.get(request.params.threadId) };
    }
    case "thread/rename": {
      if (!composition.threadService) throw new Error("unsupported");
      return {
        thread: await composition.threadService.rename(request.params.threadId, request.params),
      };
    }
    case "thread/pin": {
      if (composition.environment !== "local" || !composition.threadService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local thread pinning is unavailable");
      }
      return { thread: await composition.threadService.pin(request.params.threadId) };
    }
    case "thread/unpin": {
      if (composition.environment !== "local" || !composition.threadService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local thread pinning is unavailable");
      }
      return { thread: await composition.threadService.unpin(request.params.threadId) };
    }
    case "thread/activityReview": {
      if (composition.environment !== "local" || !composition.threadService) {
        throw new AppServerOperationError(503, "server_unavailable", "Local activity review is unavailable");
      }
      const { threadId, terminalTurnId, settled } = request.params;
      try {
        return { thread: await composition.threadService.setActivityReview(threadId, terminalTurnId, settled) };
      } catch (error) {
        if (error instanceof LocalThreadActivityConflictError) {
          throw new AppServerOperationError(409, "conflict", error.message);
        }
        throw error;
      }
    }
    case "thread/archive": {
      if (!composition.threadService) throw new Error("unsupported");
      return { thread: await composition.threadService.archive(request.params.threadId) };
    }
    case "thread/unarchive": {
      if (!composition.threadService) throw new Error("unsupported");
      return { thread: await composition.threadService.unarchive(request.params.threadId) };
    }
    case "provider/catalog": {
      if (composition.hostedProviderDiscoveryService) {
        return composition.hostedProviderDiscoveryService.catalog(request.params.runId);
      }
      if (!composition.providerService) throw new Error("unsupported");
      return { providers: composition.providerService.listCatalog() };
    }
    case "provider/models": {
      if (composition.hostedProviderDiscoveryService) {
        return composition.hostedProviderDiscoveryService.models(request.params.runId, request.params.providerId, request.params.query);
      }
      if (!composition.providerService) throw new Error("unsupported");
      return composition.providerService.listModels(request.params.providerId, request.params.query);
    }
    case "provider/models/refresh": {
      if (composition.hostedProviderDiscoveryService) {
        return composition.hostedProviderDiscoveryService.refresh(request.params.runId, request.params.providerId);
      }
      if (!composition.providerService) throw new Error("unsupported");
      return composition.providerService.refreshProviderModels(request.params.providerId);
    }
    case "provider/credentials/list": {
      if (!composition.hostedProviderCredentialService) throw new Error("unsupported");
      return composition.hostedProviderCredentialService.list(request.params.runId);
    }
    case "provider/credentials/connect": {
      if (!composition.hostedProviderCredentialService) throw new Error("unsupported");
      return composition.hostedProviderCredentialService.connect(request.params.runId, request.params.request);
    }
    case "provider/credentials/update": {
      if (!composition.hostedProviderCredentialService) throw new Error("unsupported");
      return composition.hostedProviderCredentialService.update(request.params.runId, request.params.credentialId, request.params.request);
    }
    case "provider/credentials/disconnect": {
      if (!composition.hostedProviderCredentialService) throw new Error("unsupported");
      await composition.hostedProviderCredentialService.disconnect(request.params.runId, request.params.credentialId);
      return { disconnected: true };
    }
    case "provider/credentials/validate": {
      if (!composition.hostedProviderCredentialService) throw new Error("unsupported");
      return composition.hostedProviderCredentialService.validate(request.params.runId, request.params.credentialId, request.params.request);
    }
    case "provider/preferences/read": {
      if (composition.environment === "local") {
        if (!composition.localProviderPreferenceService) throw new Error("unsupported");
        return composition.localProviderPreferenceService.read(request.params.runId, request.params.localScope);
      }
      if (!composition.hostedProviderPreferenceService) throw new Error("unsupported");
      return composition.hostedProviderPreferenceService.read(request.params.runId);
    }
    case "provider/preferences/update": {
      if (composition.environment === "local") {
        if (!composition.localProviderPreferenceService) throw new Error("unsupported");
        return composition.localProviderPreferenceService.update(request.params.runId, request.params.request, request.params.localScope);
      }
      if (!composition.hostedProviderPreferenceService) throw new Error("unsupported");
      return composition.hostedProviderPreferenceService.update(request.params.runId, request.params.request);
    }
    case "provider/local-model-visibility/read": {
      if (composition.environment !== "local" || !composition.localProviderPreferenceService) throw new Error("unsupported");
      return composition.localProviderPreferenceService.readModelVisibility(request.params.localScope);
    }
    case "provider/local-model-visibility/set": {
      if (composition.environment !== "local" || !composition.localProviderPreferenceService) throw new Error("unsupported");
      const { providerId, modelIds, localScope } = request.params;
      return composition.localProviderPreferenceService.setProviderVisibleModels(providerId, modelIds, localScope);
    }
    case "provider/resolve": {
      if (composition.environment === "local") throw new Error("unsupported");
      if (!composition.hostedProviderPreferenceService) throw new Error("unsupported");
      return composition.hostedProviderPreferenceService.resolve(request.params.runId, request.params.request);
    }
    case "provider/current": {
      if (!composition.providerService) throw new Error("unsupported");
      return { selection: await composition.providerService.getSelection() };
    }
    case "provider/select": {
      if (!composition.providerService) throw new Error("unsupported");
      return {
        selection: await composition.providerService.select(
          request.params,
          composition.providerConfiguration,
        ),
      };
    }
    case "provider/clear": {
      if (!composition.providerService) throw new Error("unsupported");
      await composition.providerService.clearSelection();
      return { selection: null };
    }
  }
}

function knownMethod(body: unknown): AppServerMethod | null {
  if (!body || typeof body !== "object" || !("method" in body)) return null;
  const method = (body as { method?: unknown }).method;
  const parsed = AppServerMethodSchema.safeParse(method);
  return parsed.success ? parsed.data : null;
}

function hasIncompatibleVersion(body: unknown): boolean {
  return !!body && typeof body === "object" && "protocolVersion" in body &&
    (body as { protocolVersion?: unknown }).protocolVersion !== APP_SERVER_PROTOCOL_VERSION;
}

function methodError(
  method: AppServerMethod,
  statusCode: number,
  code: AppServerError["code"],
  message: string,
  details?: Pick<AppServerError, "statusCode" | "operationCode" | "retryable" | "correlationId" | "metadata">,
  responseHeaders?: Record<string, string>,
): AppServerHttpResult {
  const response: AppServerResponse = AppServerResponseSchema.parse({
    protocolVersion: APP_SERVER_PROTOCOL_VERSION,
    method,
    ok: false,
    error: AppServerErrorSchema.parse({ code, message, ...details }),
  });
  return { statusCode, headers: { ...JSON_HEADERS, ...responseHeaders }, payload: response };
}

function genericError(
  statusCode: number,
  code: "unauthorized" | "protocol_incompatible" | "invalid_request",
  message: string,
): AppServerHttpResult {
  return {
    statusCode,
    headers: JSON_HEADERS,
    payload: AppServerErrorSchema.parse({ code, message }),
  };
}

function errorMessage(method: AppServerMethod): string {
  if (method.startsWith("provider/")) return "Provider operation is invalid or unavailable";
  if (method.startsWith("workspace/")) return "Workspace operation is invalid or unavailable";
  if (method.startsWith("thread/")) return "Thread operation is invalid or unavailable";
  return "App Server request is invalid";
}

function isAuthorized(header: string | undefined, credential: string): boolean {
  if (!credential || !header?.startsWith("Bearer ")) return false;
  const encoder = new TextEncoder();
  const supplied = encoder.encode(header.slice("Bearer ".length));
  const expected = encoder.encode(credential);
  let difference = supplied.length ^ expected.length;
  const length = Math.max(supplied.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (supplied[index] ?? 0) ^ (expected[index] ?? 0);
  }
  return difference === 0;
}

function isLoopbackHost(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(`http://${value}`);
    return url.username === "" && url.password === "" && url.pathname === "/" &&
      url.search === "" && url.hash === "" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}

function isLoopbackOrigin(value: string | undefined): boolean {
  if (!value || value === "null") return true;
  try {
    const url = new URL(value);
    return url.origin === value && url.username === "" && url.password === "" &&
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  } catch {
    return false;
  }
}

// Installed Desktop builds validate each session strictly. Only clients that
// understand worker links can accept dispatch metadata in a session list.
function withoutDispatch(session: HostedSession): HostedSession {
  const { dispatch: _dispatch, ...compatible } = session;
  return compatible;
}
