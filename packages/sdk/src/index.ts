export { startedChats } from "./workflow/started-chats.js";
export { integrationOutput, redactIntegrationValue } from "./workflow/integration-output.js";
export { deleteHostedAccount, type AccountDeletionResult } from "./platform/account-deletion.js";
export { prepareAgentHandoff, quoteAgentReply, type HandoffMessage, type HandoffMode, type HandoffOptions } from "./workflow/agent-handoff.js";
export {
  APP_SERVER_PROTOCOL_VERSION, type SidebarPreferences, type SidebarResult,
  reviewedHandoffMessagesSchema, type ReviewedHandoffSnapshot, type ReviewedHandoffResult,
} from "@legioncode/app-server/protocol";
export {
  createProviderAppServerTransport,
  type ProviderAppServerTransportOptions,
} from "./providers/app-server-transport.js";
export {
  AppServerClientError,
  GitMutationError,
  createAppServerClient,
  type AppServerClient,
  type AppServerClientOptions,
  type AppServerRequest,
  type AppServerTransport,
  type HostedChatSubmissionAcknowledgement,
  type WorkspaceGrantSource,
  type ArtifactReviewLookupResult,
} from "./platform/app-server-client.js";
export { ConversationScopeHttpError } from "./platform/conversation-scope-error.js";
export { sameConversationScope, type ConversationScope } from "./platform/conversation-scope.js";
export { canResumeConversationTurn, createConversationInputCommands, createChatThreadInputConfiguration } from "./platform/conversation-input-commands.js";
export { interruptAndAwaitTerminal } from "./platform/conversation-interruption.js";
export { settledTurnCache } from "./platform/settled-turn-cache.js";
export {
  followConversationLifecycleProjection,
  replayConversationLifecycleProjection,
  type ConversationLifecycleContinuationStatus,
  type ConversationLifecycleProjectionBindings,
} from "./platform/conversation-lifecycle.js";
export { createLocalSubagentGraphReadOwner, followLocalSubagentGraph } from "./platform/local-subagent-graph-continuation.js";
export {
  acquireSubmissionAttempt,
  captureReviewedSubmission,
  findSubmissionAttempt,
  finishSubmissionAttempt,
  freezeSubmissionWireBody,
  observeSubmissionAcknowledgement,
  retainSubmissionReservation,
  retireSessionSubmissionAttempts,
  retireSubmissionIntent,
  watchPendingSubmission,
} from "./platform/submission-attempt-registry.js";
export type {
  SubmissionAttempt,
  SubmissionOutcome,
} from "./platform/submission-attempt-registry.js";
export { hasCanonicalLifecycleEvidence } from "./platform/submission-evidence.js";
export {
  submitConversationMessage,
  type ConversationSubmissionBindings,
  type ConversationSubmissionDispatch,
} from "./platform/conversation-submission.js";
export {
  approvedNativeHandoff,
  dispatchHostedConversationSubmission,
  type HostedConversationSubmissionBindings,
} from "./platform/hosted-conversation-submission.js";
export {
  AppServerTransportError,
  cloudCheckoutTimeoutMs,
  createAppServerHttpTransport,
  type AppServerHttpTransportOptions,
} from "./platform/app-server-http-transport.js";
export {
  DefaultPlatformClient,
  createPlatformClient,
} from "./platform/client.js";
export {
  PlatformClientContractError,
  PlatformClientOperationError,
  normalizePlatformClientOperationError,
  parsePlatformOperationErrorCode,
  parseProtocolErrorEnvelope,
  type PlatformClientOperationErrorCode,
} from "./platform/errors.js";
export {
  createPlatformHttpTransport,
  type PlatformHttpTransportOptions,
} from "./platform/http-transport.js";
export {
  HOOK_OBSERVERS, matchesTool, observerKey, observerTool, observerToolPattern,
  HookHandlerIdSchema,
  HookDefinitionSchema,
  type HookDefinition,
  HookInvocationAuditEventSchema,
  type HookInvocationAuditEvent,
} from "@repo/hook-protocol";
export {
  HookAuditProjectionError,
  applyHookAuditLifecycleEvent,
  buildHookSettingsAuditReadModel,
  buildHookStats,
  createHookAuditProjection,
  projectHookAuditLifecycleEvent,
  replayHookAuditLifecycleEvents,
  type HookAuditProjectionState,
  type HookSettingsAuditReadModel,
  type HookStatsReadModel,
} from "./platform/hook-audit-projection.js";
export {
  LifecycleEventSchema,
  ApprovalIdSchema,
  EventIdSchema,
  ItemIdSchema,
  RunAttemptIdSchema,
  RunIdSchema,
  HostedSessionParamsSchema,
  ThreadIdSchema,
  TurnIdSchema,
  TurnScopeBootstrapRequestSchema,
  TurnScopeBootstrapSchema,
  TurnScopeReadQuerySchema,
  ChatRequestBodySchema,
  WorkspaceIdSchema,
  ContextBudgetSnapshotSchema,
  UsageCostSnapshotSchema,
  TurnDiffPayloadSchema,
  type ApprovalId,
  type EventId,
  type EventIdempotencyKey,
  type ItemId,
  type ItemKind,
  type LifecycleEvent,
  type RunAttemptId,
  type ThreadId,
  type TurnDiffPayload,
  type TurnId,
  type TurnScopeBootstrap,
  type TurnScopeReadQuery,
  type ChatRequestBody,
  type ContextBudgetSnapshot,
  type UsageCostSnapshot,
  type RepositoryContentsResponse,
  type RepositoryReadBranch,
  type RepositoryReadRepository,
} from "@repo/platform-protocol";
export {
  turnIdFromRunId,
  turnSeedFromLatestUserMessage,
} from "@repo/platform-protocol/lifecycle-turn-routing";
export { buildDiffContentFromTurnDiff } from "./platform/turn-diff-patch.js";
export {
  EnqueueThreadInputCommandSchema,
  ListThreadInputsCommandSchema,
  RemoveThreadInputCommandSchema,
  ResumeTurnCommandSchema,
  ResumeTurnReceiptSchema,
  StartQueuedThreadInputCommandSchema,
  SteerQueuedThreadInputCommandSchema,
  SteerTurnCommandSchema,
  ThreadInputCommandSchema,
  ThreadInputConfigurationSchema,
  ThreadInputContentSchema,
  ThreadInputImageSchema,
  ThreadInputQueueItemSchema,
  ThreadInputQueueSnapshotSchema,
  ThreadInputWorkspaceIdSchema,
  ThreadInputReceiptSchema,
  ThreadInputUpdateContentSchema,
  UpdateThreadInputCommandSchema,
  WorkspaceScopeIdSchema,
  type ResumeTurnReceipt,
  type ThreadInputCommand,
  type ThreadInputQueueItem,
  type ThreadInputQueueSnapshot,
  type ThreadInputReceipt,
} from "@repo/platform-protocol";
export type {
  EnqueueThreadInputCommand,
  ListThreadInputsCommand,
  RemoveThreadInputCommand,
  ResumeTurnCommand,
  StartQueuedThreadInputCommand,
  SteerQueuedThreadInputCommand,
  SteerTurnCommand,
  UpdateThreadInputCommand,
} from "./platform/conversation-input-types.js";
export {
  followLifecycleEvents,
  isRetryableLifecycleTransportError,
  replayLifecycleEventsWithRetry,
} from "./platform/lifecycle-continuation.js";
export {
  ConversationHistoryReadError,
  parseConversationHistoryPage,
  projectConversationHistoryMessages,
  readConversationHistory,
  readConversationHistoryItems,
  type ConversationHistoryContentPart,
  type ConversationHistoryDisplayRecord,
  type ConversationHistoryPartKind,
  type ConversationHistorySourceMessage,
  type ConversationHistoryPage,
  type ConversationHistoryReadOptions,
  type ConversationHistoryReadResult,
} from "./platform/conversation-history.js";
export type { ConversationHistoryMessage } from "@repo/platform-protocol";
export {
  LifecycleContinuationError,
  createLifecycleOrderingState,
  type LifecycleContinuationErrorCode,
  type LifecycleOrderingState,
} from "./platform/lifecycle-ordering.js";
export {
  FollowLifecycleRequestSchema,
  GetTurnDiffRequestSchema,
  GetTurnDiffResponseSchema,
  InterruptTurnRequestSchema,
  InterruptTurnResponseSchema,
  CompactTurnRequestSchema,
  CompactTurnResponseSchema,
  ReplayLifecycleEventsRequestSchema,
  ReplayLifecycleEventsResponseSchema,
  StartTurnRequestSchema,
  StartTurnResponseSchema,
  SubmitLifecycleApprovalRequestSchema,
  SubmitUserInputResponseRequestSchema,
  type FollowLifecycleRequest,
  type GetTurnDiffRequest,
  type GetTurnDiffResponse,
  type InterruptTurnRequest,
  type InterruptTurnResponse,
  type CompactTurnRequest,
  type CompactTurnResponse,
  type ReplayLifecycleEventsRequest,
  type ReplayLifecycleEventsResponse,
  type StartTurnRequest,
  type StartTurnResponse,
  type SubmitLifecycleApprovalRequest,
  type SubmitUserInputResponseRequest,
} from "./platform/lifecycle-types.js";
export {
  CreateRunRequestSchema,
  CreateThreadRequestSchema,
  ListArtifactsRequestSchema,
  ListArtifactsResponseSchema,
  ListThreadsRequestSchema,
  ListThreadsResponseSchema,
  ReplayRunEventsRequestSchema,
  ReplayRunEventsResponseSchema,
  SubmitApprovalRequestSchema,
  type CreateRunRequest,
  type CreateThreadRequest,
  type ListArtifactsRequest,
  type ListArtifactsResponse,
  type ListThreadsRequest,
  type ListThreadsResponse,
  type PlatformClient,
  type PlatformClientOperationOptions,
  type PlatformClientTransport,
  type ReplayRunEventsRequest,
  type ReplayRunEventsResponse,
  type SubmitApprovalRequest,
} from "./platform/types.js";
export {
  ProviderClient,
  createProviderClient,
  type ProviderClientTransport,
} from "./providers/client.js";
export {
  deriveSelectionSnapshot,
  sameHostedProviderSettings,
  getSelectableModelsForProvider,
  resolveConstrainedModelId,
  resolveModelForResolvedProvider,
  resolvePendingVisibleModelId,
  resolveSelectedModelIdForProvider,
  type ProviderSelectionSnapshot,
} from "./providers/selection.js";
export {
  createByokCloudTransport,
  type ProviderCloudTransportOptions,
} from "./providers/cloud-transport.js";
export {
  ProviderClientContractError,
  ProviderClientOperationError,
  ProviderClientTransitionError,
  isProviderErrorEnvelope,
  isRetryableProviderClientErrorCode,
  normalizeProviderClientOperationError,
  parseProviderOperationErrorCode,
  parseProviderErrorEnvelope,
  type ProviderClientOperationErrorCode,
} from "./providers/errors.js";
export {
  PROVIDER_LIFECYCLE_STEPS,
  createInitialProviderLifecycleState,
  isProviderLifecycleStep,
  transitionProviderLifecycle,
  type ProviderLifecycleTransition,
  type ProviderLifecycleState,
  type ProviderLifecycleStep,
} from "./providers/state-machine.js";
export {
  type ProviderModelsQuery,
  BYOKCredentialSchema,
  BYOKCredentialConnectRequestSchema,
  BYOKCredentialUpdateRequestSchema,
  BYOKCredentialValidateRequestSchema,
  BYOKCredentialValidateResponseSchema,
  BYOKDiscoveredProviderModelsQuerySchema,
  BYOKDiscoveredProviderModelsRefreshResponseSchema,
  BYOKDiscoveredProviderModelsResponseSchema,
  BYOKErrorCodeSchema,
  BYOKErrorEnvelopeSchema,
  BYOKErrorSchema,
  BYOKPreferenceSchema,
  BYOKPreferencesUpdateRequestSchema,
  BYOKResolutionSchema,
  BYOKResolveRequestSchema,
  ProviderRegistryEntrySchema,
  type BYOKCredential,
  type BYOKCredentialConnectRequest,
  type BYOKCredentialUpdateRequest,
  type BYOKCredentialValidateRequest,
  type BYOKCredentialValidateResponse,
  type BYOKDiscoveredProviderModelsQuery,
  type BYOKDiscoveredProviderModelsRefreshResponse,
  type BYOKDiscoveredProviderModelsResponse,
  type BYOKError,
  type BYOKErrorCode,
  type BYOKErrorEnvelope,
  type BYOKPreference,
  type BYOKPreferencesUpdateRequest,
  type BYOKResolution,
  type BYOKResolveRequest,
  type ProviderRegistryEntry,
} from "./providers/types.js";
export {
  createTurnWorkflowProjection,
  applyLifecycleEvent,
  replayTurnWorkflowProjection,
  workflowPhaseLabel,
  type TurnWorkflowProjection,
  type WorkflowItem,
  type WorkflowTerminal,
  type WorkflowTerminalState,
  type WorkflowPhase,
  type WorkflowItemKind,
  type WorkflowItemStatus,
  type WorkflowApproval,
  type WorkflowApprovalOption,
  type WorkflowRequest,
  type WorkflowRequestQuestion,
  type WorkflowRequestAnswer,
} from "./workflow/turn-workflow-projection.js";
export {
  projectApprovalPresentation,
  type WorkflowApprovalPresentation,
} from "./workflow/approval-presentation.js";
export {
  chatToolLabel,
  groupToolActivity,
  isCollapsibleOperation,
  checkoutGitCommand,
  integrationInvocation,
  integrationLabel,
  pullRequestAttachment,
  toolIntegrationName,
  buildSegmentTitle,
  buildActiveWorkflowTrace,
  type ActiveWorkflowTraceProjection,
  type ToolActivitySegment,
} from "./workflow/tool-activity-grouping.js";
export {
  projectSidebarTerminalTurn,
  projectThreadSidebar,
  type ProjectThreadSidebarInput,
  type ThreadSidebarActivityReview,
  type ThreadSidebarActivityRun,
  type ThreadSidebarDisplayStatus,
  type ThreadSidebarItem,
  type ThreadSidebarPlacement,
  type ThreadSidebarReadModel,
  type ThreadSidebarSourceState,
  type ThreadSidebarThreadInput,
  type ThreadSidebarWorkspaceGroup,
  type ThreadSidebarWorkspaceInput,
} from "./navigation/thread-sidebar-projection.js";
export { userIdFromExternalId, workspaceIdFromExternalId } from "@repo/platform-protocol";
export {
  parseReadFileOutput,
  normalizeReadFileContent,
  type ReadFileOutput,
} from "./platform/read-file-output.js";

export * from "./platform/conversation-history.js";
export * from "./platform/local-thread-history.js";

export {
  createLifecycleProjection,
  applyConversationLifecycleEvent,
  applyConversationLifecycleRecovery,
  replayLifecycleProjection,
  lifecyclePhaseLabel,
  type LifecycleProjection,
  type LifecycleProjectionTerminalState,
  type LifecycleProjectionPhase,
  type LifecycleProjectionItemStatus,
  type LifecycleProjectionItem,
  type LifecycleProjectionApproval,
  type LifecycleProjectionTerminal,
} from "./workflow/conversation-lifecycle-projection.js";
export { mergeLifecycleProjections } from "./workflow/merge-lifecycle-projections.js";

export {
  buildConversationTurns,
  hasSubmissionReceipt,
  readCanonicalTurnId,
  resolveMessageTimestamp,
  type ConversationMessage,
  type ConversationTurn,
} from "./platform/conversation-turns.js";
export { collectLifecycleTurnDiffFiles } from "./platform/conversation-turn-diff.js";

export type {
  HostedSession,
  HostedSessionWorkspaceContext,
  HostedSessionPullRequestsResponse,
  HostedSessionCreateRequest,
  HostedSessionReadReceipt,
} from "@repo/platform-protocol";

export type {
  HostedWorkspaceConfiguration,
  HostedWorkspaceConfigurationReadRequest,
  HostedWorkspaceConfigurationUpdateRequest,
  HostedWorkspaceSelectRequest,
  HostedWorkspaceRepository,
  HostedWorkspaceRecord,
  HostedWorkspaceSelection,
  HostedWorkspaceListItem,
  HostedWorkspaceListResponse,
} from "@repo/platform-protocol";

export type {
  LocalWorkspaceFileEntry,
  LocalWorkspaceListFilesResult,
  LocalWorkspaceListFilesParams,
  LocalWorkspaceReadFileParams,
  CheckoutListFilesResult,
  CheckoutReadFileResult,
  LocalTurnStartParams,
  LocalTurnInterruptParams,
  LocalThreadHistoryParams,
  LocalThreadHistoryResult,
  LocalThreadHistoryMessagesContinuation,
  LocalThreadHistoryMessagesWindow,
} from "@legioncode/app-server/protocol";
export { TurnAdmissionSchema, type TurnAdmission } from "@repo/platform-protocol";

export { createAppServerLifecycleClient } from "./platform/app-server-lifecycle.js";

export { LOCAL_WORKSPACE_PATH_MAX_BYTES, LOCAL_WORKSPACE_FILE_PREVIEW_MAX_BYTES, LOCAL_WORKSPACE_DIRECTORY_PAGE_MAX_BYTES, LOCAL_WORKSPACE_DIRECTORY_CURSOR_MAX_CHARS } from "@legioncode/app-server/protocol";
export { LocalTurnStartParamsSchema } from "@legioncode/app-server/protocol";
export {
  LocalTurnConfigurationSchema,
  LocalTurnConfigurationOptionsSchema,
  LocalTurnMediaLimitsSchema,
  type LocalTurnConfiguration,
  type LocalTurnConfigurationOptions,
  type LocalTurnMediaLimits,
} from "@repo/platform-protocol";
export { readChatImage } from "./platform/chat-image.js";

export { loadCompletePickerInventory, loadManageProviderModelInventory, shouldLoadCompletePickerInventory, includeManagedPickerModels, assertProviderModelDiscoveryAvailable, PROVIDER_MODEL_CACHE_MAX_AGE_MS } from "./providers/model-inventory.js";
export {
  createHookDefinitionsClient, HookDefinitionsClientError, type HookDefinitionsClient,
} from "./platform/hook-definitions.js";
export {
  projectHarnessUsage,
  projectHarnessAccountUsage,
  projectHarnessAttemptElapsedMs,
  type HarnessUsageScope,
  type HarnessUsageSample,
} from "./harness/usage-projection.js";

export {
  HarnessSelectionReadRequestSchema, type HarnessSelectionResponse, type HarnessAdmissionSelection,
  HarnessUsageObservationSchema, type HarnessUsageObservation,
  HarnessProviderLimitNotificationSchema, type HarnessProviderLimitNotification,
  type HarnessActivityMeasurement, type HarnessAccountQuota, type HarnessBillingRoute,
} from "@repo/platform-protocol";
export type { HarnessTeamTarget, HarnessTeamCommand, HarnessTeamChild, HarnessTeamRun, HarnessTeamScope, HarnessTeamRequest, HarnessTeamResponse } from "@repo/platform-protocol";
export type {
  HarnessTeamRead, HarnessReviewExecution, HarnessTeamSnapshotRequest, HarnessTeamSnapshot,
  HarnessTeamDetailRequest, HarnessTeamDetail,
} from "@repo/platform-protocol";

export { launchHostedWriter, stopHostedWriter, HostedWriterError } from "./platform/hosted-writer.js";

export type { WorkflowDelegation } from "./workflow/delegations.js";

export { cloudDestination, isCloudDestinationError } from "./platform/cloud-destination.js";
export {
  assertHostedWorkspace, assertHostedFirstTurnRepository, assertHostedFirstTurnRepositoryIdentity,
  hostedConversationIdentity, hostedConversationScope, hostedLifecycleClient, hostedSubmissionClient,
  HostedFirstTurnRepositoryMismatchError, hostedChatRequest, type HostedNativeConversationBinding,
  type HostedNativeConversationOptions, type HostedConversationIdentity, type HostedTextDraft,
} from "./platform/hosted-conversation.js";
export { CloudTurnError, executeCloudTurn, type CloudModel } from "./platform/cloud-execution.js";
export { planCloudWorkers, cloudWorkerPrompt, type CloudProposal, type CloudWorkerJob } from "./platform/cloud-workers.js";

export { runDiagnostic } from "./platform/run-diagnostics.js";
