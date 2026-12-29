export { SessionWriterConflictError } from "./sessions/sessionWriter.js";
export { workspaceConfigurationVersionMigration } from "./migrations/0041-workspace-configuration-version.js";
export type { SqlClient, SqlQueryResult, SqlRow, SqlValue } from "./sql.js";
export {
  PgSqlClient,
  createPostgresSqlClient,
  withPostgresSqlClient,
  type PgConnection,
} from "./postgres/PgSqlClient.js";
export {
  withDrizzleDatabase,
  type PersistenceDatabase,
} from "./postgres/DrizzleDatabase.js";
export {
  readDatabaseMigrationsMode,
  readWorkerDatabaseConfig,
  DatabaseConfigurationError,
  DATABASE_MIGRATIONS_MODES,
  type DatabaseMigrationsMode,
  type HyperdriveConnectionBinding,
  type WorkerDatabaseConfig,
  type WorkerDatabaseEnv,
} from "./config/database.js";

export { identitySessionBootstrapMigration } from "./migrations/0002-identity-session-bootstrap.js";
export { workspaceBootstrapMigration } from "./migrations/0003-workspace-bootstrap.js";
export { providerStateBootstrapMigration } from "./migrations/0004-provider-state-bootstrap.js";
export { transcriptBootstrapMigration } from "./migrations/0005-transcript-bootstrap.js";
export { runBootstrapMigration } from "./migrations/0006-run-bootstrap.js";
export { contextMemoryPermissionsBootstrapMigration } from "./migrations/0007-context-memory-permissions-bootstrap.js";
export { artifactMetadataBootstrapMigration } from "./migrations/0008-artifact-metadata-bootstrap.js";
export { artifactRestoreLookupIndexMigration } from "./migrations/0009-artifact-restore-lookup-index.js";
export { sessionsActiveRunForeignKeyMigration } from "./migrations/0010-sessions-active-run-fk.js";
export { providerUserModelCacheTextKeyMigration } from "./migrations/0011-provider-user-model-cache-text-key.js";
export { sessionOrganizationMetadataMigration } from "./migrations/0012-session-organization-metadata.js";
export { artifactReviewMetadataMigration } from "./migrations/0013-artifact-review-metadata.js";
export { pausedRunAndSessionStatusMigration } from "./migrations/0014-paused-run-and-session-status.js";
export { providerConnectionConfigMigration } from "./migrations/0015-provider-connection-config.js";
export { canonicalEventTablesMigration } from "./migrations/0016-canonical-event-tables.js";
export { runProjectionsMigration } from "./migrations/0018-run-projections.js";
export { workspaceManifestsArtifactMetadataMigration } from "./migrations/0019-workspace-manifests-artifact-metadata.js";
export { artifactProvenanceMigration } from "./migrations/0024-artifact-provenance.js";
export { taskWorkspacesMigration } from "./migrations/0025-task-workspaces.js";
export { sessionTitleVersionMigration } from "./migrations/0026-session-title-version.js";
export { hookDefinitionsMigration } from "./migrations/0029-hook-definitions.js";
export { hostedReviewedPublicationsMigration } from "./migrations/0055-hosted-reviewed-publications.js";
export {
  runtimeEventInboxMigration,
  persistenceMigrations,
} from "./migrations/0001-runtime-event-inbox.js";
export { PostgresMigrationLedger } from "./migrations/PostgresMigrationLedger.js";
export { PostgresMigrationRunner } from "./migrations/PostgresMigrationRunner.js";
export { runWorkerPersistenceMigrations } from "./migrations/runWorkerPersistenceMigrations.js";
export type {
  MigrationLedger,
  MigrationRunResult,
  MigrationRunner,
  SqlMigration,
} from "./migrations/types.js";

export { PostgresRuntimeEventInboxRepository } from "./runtime-events/PostgresRuntimeEventInboxRepository.js";
export { MemoryRuntimeEventInboxRepository } from "./runtime-events/MemoryRuntimeEventInboxRepository.js";
export { MemoryIdentitySessionRepository } from "./identity/MemoryIdentitySessionRepository.js";
export { PostgresIdentitySessionRepository } from "./identity/PostgresIdentitySessionRepository.js";
export { MemoryWorkspaceRepository } from "./workspaces/MemoryWorkspaceRepository.js";
export { PostgresWorkspaceRepository } from "./workspaces/PostgresWorkspaceRepository.js";
export { InvalidTranscriptSnapshotError } from "./sessions/types.js";
export { MemoryTranscriptRepository } from "./sessions/MemoryTranscriptRepository.js";
export { appendCompletedTurnReview } from "./sessions/appendCompletedTurnReview.js";
export { PostgresTranscriptRepository } from "./sessions/PostgresTranscriptRepository.js";
export type {
  LegacyHistoryImportInput,
  LegacyHistoryImportMessage,
  LegacyHistoryImportRecord,
  LegacyHistoryImportResult,
} from "./sessions/types.js";
export { PostgresHarnessControlPlaneRepository, HarnessControlPlaneConflictError } from "./harness/PostgresHarnessControlPlaneRepository.js";
export type {
  HarnessControlPlaneScope, StoredHarnessInstance, ResolveHarnessAdmissionSelectionInput,
  ResolvedHarnessAdmissionSelection, HarnessAdmissionCredentialMetadata,
} from "./harness/PostgresHarnessControlPlaneRepository.js";
export { PostgresTurnAdmissionRepository, TurnAdmissionConflictError } from "./turn-admissions/PostgresTurnAdmissionRepository.js";
export {
  HostedReviewedPublicationLocatorSchema,
  HostedReviewedPublicationRecordSchema,
  HostedReviewedPublicationScopeSchema,
  PostgresHostedReviewedPublicationRepository,
  type HostedReviewedPublicationLocator,
  type HostedReviewedPublicationRecord,
  type HostedReviewedPublicationScope,
  type HostedReviewedPublicationSessionRecord,
} from "./hosted-publications/PostgresHostedReviewedPublicationRepository.js";
export {
  NativeProviderBindingScopeSchema,
  NativeProviderBindingSchema,
  NativeProviderAdmissionRouteSchema,
  providerAdmissionId,
  parseNativeProviderBindingForAdmission,
  type NativeProviderBindingScope,
  type NativeProviderBinding,
  type NativeProviderAdmissionRoute,
  type NativeProviderAdmissionCaptureInput,
  type NativeProviderAdmissionCapture,
} from "./turn-admissions/native-provider-binding.js";
export type {
  HarnessAdmissionReceipt,
  NativeRootAdmissionGuardInput,
  AdmitContinuationInput,
  AdmitTurnWithPromptInput,
  InterruptedTurnTarget,
  InterruptedTurnTargetInput,
  ReserveQueuedStartInput,
  ReserveQueuedStartResult,
  ReserveTurnAdmissionInput,
  TurnAdmissionRecord,
  TurnAdmissionRepository,
} from "./turn-admissions/types.js";
export { MemoryRunRepository } from "./runs/MemoryRunRepository.js";
export { PostgresRunRepository } from "./runs/PostgresRunRepository.js";
export { buildThreadTitlePreview, sanitizePromptForTitle } from "./thread-titles/ThreadTitlePreview.js";
export { MemoryThreadTitleRepository } from "./thread-titles/MemoryThreadTitleRepository.js";
export { PostgresThreadTitleRepository } from "./thread-titles/PostgresThreadTitleRepository.js";
export type {
  PersistThreadTitleInput,
  ThreadTitleRepository,
} from "./thread-titles/types.js";
export { InMemoryEventRepository } from "./memory/InMemoryEventRepository.js";
export { PostgresMemoryEventRepository } from "./memory/PostgresMemoryEventRepository.js";
export { PostgresEventStore } from "./canonical-events/PostgresEventStore.js";
export { PostgresLifecycleEventStore } from "./lifecycle-events/PostgresLifecycleEventStore.js";
export { PostgresHarnessObservationRepository } from "./harness/PostgresHarnessObservationRepository.js";
export type { HostedObservationOwner } from "./harness/PostgresHarnessObservationRepository.js";
export {
  PostgresLifecycleApprovalGrantReader,
  type MatchingInChatApprovalGrantQuery,
} from "./lifecycle-events/PostgresLifecycleApprovalGrantReader.js";
export { MemoryEventStore, MemoryLifecycleEventStore, withLiveLifecycleReads } from "@repo/event-store";
export type {
  LifecycleEventStore,
  ReplayLifecycleEventsInput,
  ReplayLifecycleEventsResult,
} from "@repo/event-store";
export { PostgresLifecycleProjectionRepository } from "./lifecycle-projections/PostgresLifecycleProjectionRepository.js";
export { lifecycleEventsProjectionsMigration } from "./migrations/0020-lifecycle-events-projections.js";
export { canonicalWorkspaceManifestMigration } from "./migrations/0021-canonical-workspace-manifest.js";
export { threadTitleReadReceiptsMigration } from "./migrations/0023-thread-title-read-receipts.js";
export { chatDurabilityMigration } from "./migrations/0032-chat-durability.js";
export { threadInputsAndContinuationsMigration } from "./migrations/0033-thread-inputs-and-continuations.js";
export { legacyHistoryImportReceiptsMigration } from "./migrations/0034-legacy-history-import-receipts.js";
export { PostgresThreadInputRepository, ThreadInputConflictError } from "./thread-inputs/PostgresThreadInputRepository.js";
export type {
  CreateThreadInput,
  StoredThreadInput,
  ThreadInputMutation,
  ThreadInputRepository,
  ThreadInputScope,
  UpdateThreadInput,
} from "./thread-inputs/types.js";
export { PostgresWorkspaceManifestRepository } from "./workspace-manifests/PostgresWorkspaceManifestRepository.js";
export { PostgresThreadProjectionRepository } from "./thread-projections/PostgresThreadProjectionRepository.js";
export { projectThreadEvents } from "./thread-projections/ThreadProjectionProjector.js";
export { PostgresRunProjectionRepository } from "./run-projections/PostgresRunProjectionRepository.js";
export { projectRunEvents } from "./run-projections/RunProjectionProjector.js";
export {
  LifecycleProjector,
  projectLifecycleEvents,
} from "./lifecycle-projections/LifecycleProjector.js";
export {
  LIFECYCLE_PROJECTION_VERSION,
  LifecycleProjectionError,
  LifecycleProjectionSnapshotSchema,
  type LifecycleProjectionSnapshot,
} from "./lifecycle-projections/types.js";
export { PostgresArtifactMetadataRepository } from "./artifact-metadata/PostgresArtifactMetadataRepository.js";
export {
  THREAD_PROJECTION_VERSION,
  ThreadProjectionError,
  type RebuildThreadProjectionInput,
  type ThreadProjectionEventInput,
  type ThreadProjectionRepository,
  type ThreadProjectionSnapshot,
  type ThreadReadReceipt,
  type AcknowledgeThreadInput,
} from "./thread-projections/types.js";
export {
  ApprovalProjectionStatusSchema,
  RUN_PROJECTION_VERSION,
  RunProjectionError,
  ToolCallProjectionStatusSchema,
  buildApprovalDecisionSqlList,
  buildApprovalProjectionStatusSqlList,
  buildToolCallProjectionStatusSqlList,
  type ApprovalProjection,
  type ApprovalProjectionStatus,
  type RebuildRunProjectionInput,
  type RunProjectionEventInput,
  type RunProjectionRepository,
  type RunProjectionSnapshot,
  type ToolCallProjection,
  type ToolCallProjectionStatus,
} from "./run-projections/types.js";
export {
  ARTIFACT_METADATA_VERSION,
  ArtifactMetadataRecordSchema,
  artifactMetadataVersion,
  projectArtifactMetadataEvent,
  type ArtifactMetadataRecord,
  type ArtifactMetadataRepository,
} from "./artifact-metadata/types.js";
export { MemoryContextRepository } from "./context/MemoryContextRepository.js";
export { PostgresContextRepository } from "./context/PostgresContextRepository.js";
export { MemoryPermissionRepository } from "./permissions/MemoryPermissionRepository.js";
export { PostgresPermissionRepository } from "./permissions/PostgresPermissionRepository.js";
export { MemoryArtifactRepository } from "./artifacts/MemoryArtifactRepository.js";
export { PostgresArtifactRepository } from "./artifacts/PostgresArtifactRepository.js";
export { PostgresTaskWorkspaceRepository } from "./task-workspaces/PostgresTaskWorkspaceRepository.js";
export {
  TaskWorkspacePersistenceError,
  type SettleTaskCheckoutInput,
  type TaskCheckoutBinding,
  type TaskCheckoutIssuanceRepository,
  type TaskCheckoutIssuanceReservation,
  type PersistedTaskCheckoutExecutionDomain,
  type TaskCheckoutRepository,
  type TaskWorkspaceRepository,
  type WorkspaceSnapshotRepository,
} from "./task-workspaces/types.js";
export {
  PostgresCredentialStore,
  PostgresPreferenceStore,
  PostgresProviderAuditLog,
  PostgresProviderModelCacheStore,
  PostgresProviderRegistryCacheStore,
  PostgresProviderQuotaStore,
  PostgresUserProviderModelCacheStore,
  MemoryCredentialStore,
  MemoryPreferenceStore,
  MemoryProviderAuditLog,
  MemoryProviderModelCacheStore,
  MemoryProviderQuotaStore,
  parseJsonColumn,
  stringifyJsonColumn,
} from "./providers/index.js";
export type {
  EncryptedOAuthToken,
  AccountSignIn, ProviderIdentity, IdentityProvider,
  GitHubIdentitySessionInput,
  IdentitySessionRecord,
  IdentitySessionRepository,
} from "./identity/types.js";
export type {
  CredentialConnectionStore,
  CreateCredentialConnectionInput,
  CredentialStore,
  ProviderAuditEvent,
  ProviderAuditLog,
  ProviderAuditEventType,
  ProviderAuditStatus,
  ProviderCredentialStatus,
  ProviderCredentialRecord,
  ProviderModelCacheRecord,
  ProviderModelCacheStore,
  PreferenceStore,
  ProviderQuotaStore,
  SetCredentialInput,
  UserScopedCacheKey,
} from "./providers/types.js";
export {
  PROVIDER_AUDIT_EVENT_TYPES,
  PROVIDER_AUDIT_STATUSES,
  PROVIDER_CREDENTIAL_STATUSES,
  buildProviderAuditEventTypeSqlList,
  buildProviderAuditStatusSqlList,
  buildProviderCredentialStatusSqlList,
} from "./providers/types.js";
export type {
  RepositoryRecord,
  SelectWorkspaceInput,
  WorkspaceConfigurationRecord,
  UpdateWorkspaceConfigurationInput,
  WorkspaceConfigurationUpdateResult,
  WorkspaceBootstrapRecord,
  WorkspaceListItem,
  WorkspaceRecord,
  WorkspaceRepository,
  WorkspaceSelectionRecord,
  WorkspaceStatus,
} from "./workspaces/types.js";
export { RepositoryIdentityConflictError } from "./workspaces/types.js";
export { WORKSPACE_STATUSES } from "./workspaces/types.js";
export type {
  AppendExistingTranscriptMessageInput,
  AppendTranscriptMessageInput,
  EnsureTranscriptSessionInput,
  ListSessionsResult,
  ListTranscriptInput,
  ListTranscriptResult,
  SessionRecord,
  SessionStatus,
  TaskRecord,
  TaskStatus,
  TranscriptMessagePartRecord,
  TranscriptMessagePartType,
  TranscriptMessageRecord,
  TranscriptMessageRole,
  TranscriptRepository,
} from "./sessions/types.js";
export {
  MESSAGE_PART_TYPES,
  MESSAGE_ROLES,
  SESSION_STATUSES,
  TASK_STATUSES,
  buildChatTitleSourceSqlList,
  buildMessagePartTypeSqlList,
  buildMessageRoleSqlList,
  buildSessionStatusSqlList,
  buildTaskStatusSqlList,
} from "./sessions/types.js";
export type {
  RuntimeEventInboxAcceptResult,
  RuntimeEventInboxEntry,
  RuntimeEventInboxRepository,
  RuntimeEventInboxStatus,
} from "./runtime-events/types.js";

export type {
  RunRecord,
  RunStatus,
  RunStepRecord,
  RunStepStatus,
  RunEventRecord,
  EnsureRunInput,
  UpdateRunStatusInput,
  AppendRunEventInput,
  UpsertRunStepInput,
  RunRepository,
} from "./runs/types.js";

export {
  RUN_STATUSES,
  RUN_STEP_STATUSES,
  buildRunStatusSqlList,
  buildRunStepStatusSqlList,
} from "./runs/types.js";

export type {
  MemoryEventRecord,
  MemoryEventRepository,
  AppendMemoryEventInput,
  AppendMemoryEventResult,
} from "./memory/types.js";

export type {
  ContextRepository,
  ContextSnapshotRecord,
  ContextSnapshotSourceRecord,
  CreateContextSnapshotInput,
  AddContextSourceInput,
} from "./context/types.js";

export type {
  PermissionRepository,
  PermissionRequestRecord,
  PermissionDecisionRecord,
  CreatePermissionRequestInput,
  CreatePermissionDecisionInput,
  PermissionRequestStatus,
  PermissionDecisionKind,
} from "./permissions/types.js";
export {
  PERMISSION_REQUEST_STATUSES,
  PERMISSION_DECISION_KINDS,
} from "./permissions/types.js";

export type {
  AppendArtifactEventInput,
  ArtifactRepository,
  UpdateArtifactStatusInput,
} from "./artifacts/types.js";

export {
  accounts,
  authSessions,
  oauthTokens,
  repos,
  providerCredentials,
  providerPreferences,
  providerAuditEvents,
  providerAxisQuota,
  providerRegistryCache,
  providerUserModelCache,
  runtimeEventInbox,
  messageParts,
  messages,
  sessions,
  tasks,
  users,
  workspaces,
  workspaceSelections,
  runs,
  runSteps,
  runEvents,
  memoryEvents,
  contextSnapshots,
  contextSnapshotSources,
  permissionRequests,
  permissionDecisions,
  artifacts,
  artifactEvents,
  artifactChangedFiles,
  canonicalEventScopeSequences,
  canonicalEvents,
  canonicalRunItemProjections,
  canonicalRunProjections,
  canonicalToolCallProjections,
  canonicalApprovalProjections,
} from "./schema/index.js";

export { sessionReadReceiptsMigration } from "./migrations/0033-session-read-receipts.js";
export { sessionActivityReviewMigration } from "./migrations/0053-session-activity-review.js";
export { PostgresSessionReadReceiptRepository } from "./session-read-receipts/PostgresSessionReadReceiptRepository.js";
export { SessionReadReceiptError } from "./session-read-receipts/types.js";
export type {
  SessionActivityReview,
  SessionReadState,
  SessionReadStateOptions,
  SessionReadReceipt,
  SessionReadReceiptRepository,
  SessionTerminalTurn,
  SetSessionActivityReviewInput,
} from "./session-read-receipts/types.js";

export { PostgresCredentialDefaultFence } from "./providers/PostgresCredentialDefaultFence.js";
export type { CredentialDefaultScope, CredentialDefaultWriteResult } from "./providers/PostgresCredentialDefaultFence.js";
export { providerCredentialDefaultEpochs } from "./schema/credential-default-epochs.js";
export { providerConnectionCustodyMigration } from "./migrations/0037-provider-connection-custody.js";
export { PostgresReviewedHandoffs } from "./identity/PostgresReviewedHandoffs.js";
export { PostgresSidebarPreferences } from "./identity/PostgresSidebarPreferences.js";

export { PostgresHarnessAdmissionBindingPort } from "./harness/PostgresHarnessAdmissionBindingPort.js";
export { PostgresHarnessReplyClaims } from "./harness/PostgresHarnessReplyClaims.js";
