import type {
  CredentialSecret,
  CredentialAcquisition,
  CredentialRefreshClaim,
  BYOKDiscoveredProviderModel,
  BYOKModelDiscoverySource,
  BYOKPreferences,
  BYOKPreferencesPatch,
  BYOKValidationMode,
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  ProviderConnectionConfig,
  ProviderId,
} from "@repo/shared-types";

export const PROVIDER_CREDENTIAL_STATUSES = [
  "connected",
  "failed",
  "revoked",
] as const;

export type ProviderCredentialStatus =
  (typeof PROVIDER_CREDENTIAL_STATUSES)[number];

export function buildProviderCredentialStatusSqlList(): string {
  return PROVIDER_CREDENTIAL_STATUSES.map((status) => `'${status}'`).join(", ");
}

export const PROVIDER_AUDIT_EVENT_TYPES = [
  "connect",
  "validate",
  "disconnect",
  "preferences",
  "resolution_failure",
] as const;

export type ProviderAuditEventType =
  (typeof PROVIDER_AUDIT_EVENT_TYPES)[number];

export function buildProviderAuditEventTypeSqlList(): string {
  return PROVIDER_AUDIT_EVENT_TYPES.map((status) => `'${status}'`).join(", ");
}

export const PROVIDER_AUDIT_STATUSES = ["success", "failure"] as const;

export type ProviderAuditStatus = (typeof PROVIDER_AUDIT_STATUSES)[number];

export function buildProviderAuditStatusSqlList(): string {
  return PROVIDER_AUDIT_STATUSES.map((status) => `'${status}'`).join(", ");
}

export interface ProviderCredentialRecord {
  credentialId: string;
  authOwnerGeneration: number;
  tokenMaterialVersion: number;
  credentialKind: CredentialSecret["type"];
  refreshClaimId: string | null;
  isDefault: boolean;
  userId: string;
  workspaceId: string;
  providerId: ProviderId;
  label: string;
  keyFingerprint: string;
  encryptedSecretJson: string;
  connectionConfig?: ProviderConnectionConfig;
  keyVersion: string;
  status: ProviderCredentialStatus;
  lastValidatedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SetCredentialInput {
  credentialId?: string;
  userId: string;
  workspaceId?: string;
  providerId: ProviderId;
  label: string;
  apiKey: string;
  connectionConfig?: ProviderConnectionConfig;
  createdBy?: string;
}

export interface CreateCredentialConnectionInput {
  userId: string;
  providerId: ProviderId;
  label: string;
  secret: CredentialSecret;
  connectionConfig?: ProviderConnectionConfig;
}
export interface CredentialConnectionStore {
  createConnection(
    input: CreateCredentialConnectionInput,
  ): Promise<ProviderCredentialRecord>;
  getConnection(connectionId: string): Promise<ProviderCredentialRecord | null>;
  acquireConnection(expected: CredentialAcquisition): Promise<{
    record: ProviderCredentialRecord;
    secret: CredentialSecret;
  } | null>;
  claimRefresh(expected: CredentialAcquisition): Promise<{
    claim: CredentialRefreshClaim;
    secret: Extract<CredentialSecret, { type: "oauth" }>;
  } | null>;
  completeRefresh(
    claim: CredentialRefreshClaim,
    secret: Extract<CredentialSecret, { type: "oauth" }>,
  ): Promise<ProviderCredentialRecord | null>;
  revokeConnection(
    expected: CredentialAcquisition,
  ): Promise<ProviderCredentialRecord | null>;
}

/** Private optimistic snapshot of the existing workspace preference row. */
export interface CredentialSelectionSnapshot {
  readonly providerId?: ProviderId;
  readonly credentialId?: string;
  readonly version: string | null;
}

export interface CredentialStore extends CredentialConnectionStore {
  /** Explicit Connect replaces a captured credential and its preference atomically.
   * When supplied, record Cloud storage consent in the same durable transaction.
   */
  reconnectCredential(
    input: SetCredentialInput,
    preferences: PreferenceStore,
    cloudStorageConsent?: typeof CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  ): Promise<ProviderCredentialRecord>;
  getCredential(
    providerId: ProviderId,
  ): Promise<ProviderCredentialRecord | null>;
  getCredentialWithKey(
    providerId: ProviderId,
  ): Promise<{ record: ProviderCredentialRecord; apiKey: string } | null>;
  setCredential(
    input: SetCredentialInput,
    expected?: CredentialAcquisition,
  ): Promise<ProviderCredentialRecord>;
  deleteCredential(
    providerId: ProviderId,
    expected?: CredentialAcquisition,
  ): Promise<void>;
  listCredentialProviders(): Promise<ProviderId[]>;
  updateCredentialMetadata(
    providerId: ProviderId,
    updates: {
      status?: ProviderCredentialStatus;
      lastValidatedAt?: string | null;
      lastErrorCode?: string | null;
      lastErrorMessage?: string | null;
    },
  ): Promise<void>;
}

export interface PreferenceStore {
  getPreferences(): Promise<BYOKPreferences>;
  updatePreferences(patch: BYOKPreferencesPatch): Promise<BYOKPreferences>;
  setCredentialLabel(credentialId: string, label: string): Promise<void>;
  deleteCredentialLabel(credentialId: string): Promise<void>;
}

export interface ProviderAuditEvent {
  eventType: ProviderAuditEventType;
  status: ProviderAuditStatus;
  providerId?: ProviderId;
  credentialId?: string;
  errorCode?: string;
  validationMode?: BYOKValidationMode;
  message?: string;
  metadataJson?: string;
}

export interface ProviderAuditLog {
  appendAuditEvent(event: ProviderAuditEvent): Promise<void>;
}

export interface ProviderQuotaStore {
  getAxisQuotaUsage(dayKey: string): Promise<number>;
  setAxisQuotaUsage(dayKey: string, usage: number): Promise<void>;
  incrementAndGetQuota(dayKey: string): Promise<number>;
}

export interface ProviderModelCacheRecord {
  providerId: string;
  models: BYOKDiscoveredProviderModel[];
  fetchedAt: string;
  expiresAt: string;
  source: BYOKModelDiscoverySource;
}

export interface UserScopedCacheKey {
  providerId: string;
  credentialId: string;
}

export interface ProviderModelCacheStore {
  getModelCache(providerId: string): Promise<ProviderModelCacheRecord | null>;
  setModelCache(record: ProviderModelCacheRecord): Promise<void>;
  invalidateModelCache(providerId: string): Promise<void>;
  getUserModelCache(
    key: UserScopedCacheKey,
  ): Promise<ProviderModelCacheRecord | null>;
  setUserModelCache(
    key: UserScopedCacheKey,
    record: ProviderModelCacheRecord,
  ): Promise<void>;
  invalidateUserModelCache(key: UserScopedCacheKey): Promise<void>;
}
