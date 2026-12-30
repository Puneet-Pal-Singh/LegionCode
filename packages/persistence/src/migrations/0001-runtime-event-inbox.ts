import { taskCheckoutOriginalReferenceMigration } from "./0054-task-checkout-original-reference.js";
import { buildRuntimeEventInboxStatusSqlList } from "../runtime-events/types.js";
import { identitySessionBootstrapMigration } from "./0002-identity-session-bootstrap.js";
import { workspaceBootstrapMigration } from "./0003-workspace-bootstrap.js";
import { providerStateBootstrapMigration } from "./0004-provider-state-bootstrap.js";
import { transcriptBootstrapMigration } from "./0005-transcript-bootstrap.js";
import { runBootstrapMigration } from "./0006-run-bootstrap.js";
import { contextMemoryPermissionsBootstrapMigration } from "./0007-context-memory-permissions-bootstrap.js";
import { artifactMetadataBootstrapMigration } from "./0008-artifact-metadata-bootstrap.js";
import { artifactRestoreLookupIndexMigration } from "./0009-artifact-restore-lookup-index.js";
import { sessionsActiveRunForeignKeyMigration } from "./0010-sessions-active-run-fk.js";
import { providerUserModelCacheTextKeyMigration } from "./0011-provider-user-model-cache-text-key.js";
import { sessionOrganizationMetadataMigration } from "./0012-session-organization-metadata.js";
import { artifactReviewMetadataMigration } from "./0013-artifact-review-metadata.js";
import { pausedRunAndSessionStatusMigration } from "./0014-paused-run-and-session-status.js";
import { providerConnectionConfigMigration } from "./0015-provider-connection-config.js";
import { canonicalEventTablesMigration } from "./0016-canonical-event-tables.js";
import { threadProjectionsMigration } from "./0017-thread-projections.js";
import { runProjectionsMigration } from "./0018-run-projections.js";
import { workspaceManifestsArtifactMetadataMigration } from "./0019-workspace-manifests-artifact-metadata.js";
import { artifactProvenanceMigration } from "./0024-artifact-provenance.js";
import { taskWorkspacesMigration } from "./0025-task-workspaces.js";
import { sessionTitleVersionMigration } from "./0026-session-title-version.js";
import { threadTitlePreviewSourceMigration } from "./0027-thread-title-preview-source.js";
import { taskCheckoutSecureSessionMigration } from "./0028-task-checkout-secure-session.js";
import { hookDefinitionsMigration } from "./0029-hook-definitions.js";
import { sessionTitleStatusMigration } from "./0031-session-title-status.js";
import { sessionThreadIdentityMigration } from "./0030-session-thread-identity.js";
import { lifecycleEventAppendOrderMigration } from "./0031-lifecycle-event-append-order.js";
import { chatDurabilityMigration } from "./0032-chat-durability.js";
import { lifecycleEventsProjectionsMigration } from "./0020-lifecycle-events-projections.js";
import { canonicalWorkspaceManifestMigration } from "./0021-canonical-workspace-manifest.js";
import { canonicalRunIdTextMigration } from "./0022-canonical-run-id-text.js";
import { threadTitleReadReceiptsMigration } from "./0023-thread-title-read-receipts.js";
import { sessionReadReceiptsMigration } from "./0033-session-read-receipts.js";
import { threadInputsAndContinuationsMigration } from "./0033-thread-inputs-and-continuations.js";
import { legacyHistoryImportReceiptsMigration } from "./0034-legacy-history-import-receipts.js";
import { nativeProviderAdmissionBindingMigration } from "./0042-native-provider-admission-binding.js";
import { taskCheckoutIssuanceMigration } from "./0043-task-checkout-issuance.js";
import { harnessBindingsMigration } from "./0045-harness-bindings.js";
import { harnessRecoveryReceiptsMigration } from "./0052-harness-recovery-receipts.js";
import { accountDeletionMigration } from "./0051-account-deletion.js";
import { accountProvidersMigration } from "./0050-account-providers.js";
import { cloudInvitationsMigration } from "./0049-cloud-invitations.js";
import { hookObserverEventsMigration } from "./0048-hook-observer-events.js";
import { antigravityHarnessMigration } from "./0047-antigravity-harness.js";
import { harnessControlPlaneMigration } from "./0046-harness-control-plane.js";
import { sessionActivityReviewMigration } from "./0053-session-activity-review.js";
import { cloudDispatchMigration } from "./0058-cloud-dispatch.js";
import { reviewedHandoffsMigration } from "./0057-reviewed-handoffs.js";
import { privatePostgresTablesMigration } from "./0058-private-postgres-tables.js";
import { privateTriggerFunctionsMigration } from "./0059-private-trigger-functions.js";
import { privateObjectDefaultsMigration } from "./0060-private-object-defaults.js";
import { sessionWritersMigration } from "./0061-session-writers.js";
import { sidebarPreferencesMigration } from "./0056-sidebar-preferences.js";
import { hostedReviewedPublicationsMigration } from "./0055-hosted-reviewed-publications.js";
import { workspaceConfigurationVersionMigration } from "./0041-workspace-configuration-version.js";
import type { SqlMigration } from "./types.js";
import { projectlessSessionRepositoryMigration } from "./0034-projectless-session-repository.js";
import { providerConnectionCustodyMigration } from "./0037-provider-connection-custody.js";

const RUNTIME_EVENT_INBOX_STATUS_SQL_LIST =
  buildRuntimeEventInboxStatusSqlList();

export const runtimeEventInboxMigration: SqlMigration = {
  id: "0001_runtime_event_inbox",
  description: "Create runtime event inbox for signed secure runtime events",
  statements: [
    `
      CREATE EXTENSION IF NOT EXISTS pgcrypto
    `,
    `
      CREATE TABLE IF NOT EXISTS runtime_event_inbox (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        payload_schema_version INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'received',
        error_message TEXT,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        processed_at TIMESTAMPTZ,
        CONSTRAINT runtime_event_inbox_status_check
          CHECK (status IN (${RUNTIME_EVENT_INBOX_STATUS_SQL_LIST})),
        CONSTRAINT runtime_event_inbox_payload_schema_version_check
          CHECK (payload_schema_version > 0)
      )
    `,
    `
      CREATE UNIQUE INDEX IF NOT EXISTS runtime_event_inbox_source_idempotency_key_idx
        ON runtime_event_inbox (source, idempotency_key)
    `,
    `
      CREATE INDEX IF NOT EXISTS runtime_event_inbox_status_received_at_idx
        ON runtime_event_inbox (status, received_at)
    `,
  ],
};

export const persistenceMigrations = [
  runtimeEventInboxMigration,
  identitySessionBootstrapMigration,
  workspaceBootstrapMigration,
  providerStateBootstrapMigration,
  transcriptBootstrapMigration,
  runBootstrapMigration,
  contextMemoryPermissionsBootstrapMigration,
  artifactMetadataBootstrapMigration,
  artifactRestoreLookupIndexMigration,
  sessionsActiveRunForeignKeyMigration,
  providerUserModelCacheTextKeyMigration,
  sessionOrganizationMetadataMigration,
  artifactReviewMetadataMigration,
  pausedRunAndSessionStatusMigration,
  providerConnectionConfigMigration,
  canonicalEventTablesMigration,
  threadProjectionsMigration,
  runProjectionsMigration,
  workspaceManifestsArtifactMetadataMigration,
  lifecycleEventsProjectionsMigration,
  canonicalWorkspaceManifestMigration,
  canonicalRunIdTextMigration,
  threadTitleReadReceiptsMigration,
  artifactProvenanceMigration,
  taskWorkspacesMigration,
  sessionTitleVersionMigration,
  threadTitlePreviewSourceMigration,
  taskCheckoutSecureSessionMigration,
  hookDefinitionsMigration,
  sessionThreadIdentityMigration,
  lifecycleEventAppendOrderMigration,
  sessionTitleStatusMigration,
  chatDurabilityMigration,
  sessionReadReceiptsMigration,
  threadInputsAndContinuationsMigration,
  legacyHistoryImportReceiptsMigration,
  projectlessSessionRepositoryMigration,
  providerConnectionCustodyMigration,
  workspaceConfigurationVersionMigration,
  nativeProviderAdmissionBindingMigration,
  taskCheckoutIssuanceMigration,
  harnessBindingsMigration,
  harnessControlPlaneMigration,
  antigravityHarnessMigration,
  hookObserverEventsMigration,
  cloudInvitationsMigration,
  accountProvidersMigration,
  accountDeletionMigration,
  harnessRecoveryReceiptsMigration,
  sessionActivityReviewMigration,
  taskCheckoutOriginalReferenceMigration,
  hostedReviewedPublicationsMigration,
  sidebarPreferencesMigration,
  reviewedHandoffsMigration,
  privatePostgresTablesMigration,
  privateTriggerFunctionsMigration,
  privateObjectDefaultsMigration,
  sessionWritersMigration,
  cloudDispatchMigration,
] as const;
