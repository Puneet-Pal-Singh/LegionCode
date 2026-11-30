import { CredentialAcquisitionSchema } from "@repo/shared-types";
import { HarnessConnectionMetadataService, HarnessConnectionMetadataSchema, type HarnessConnectionMetadataAuthority } from "../../harness/HarnessConnectionService";
import {
  DatabaseConfigurationError,
  persistenceMigrations,
  PostgresMigrationLedger,
  PostgresMigrationRunner,
  createPostgresSqlClient,
  readWorkerDatabaseConfig,
  type SqlClient,
  type WorkerDatabaseConfig,
  NativeProviderBindingScopeSchema,
} from "@repo/persistence";
import { ProviderConfigService } from "../ProviderConfigService";
import {
  PostgresCredentialStore,
  PostgresPreferenceStore,
  PostgresProviderAuditLog,
  PostgresProviderModelCacheStore,
  PostgresProviderQuotaStore,
} from "@repo/persistence";
import { DependencyError } from "../../../domain/errors";
import type { Env } from "../../../types/ai";
import { getProviderEncryptionConfig } from "./ProviderEncryptionConfig";
import {
  NativeProviderCredentialResolver,
  type NativeProviderCredentialContext,
} from "../NativeProviderCredentialResolver";
import { HarnessConnectionService, type HarnessSelectedAccountAuthority, type HarnessSelectedKeyProjection } from "../../harness/HarnessConnectionService";
import { assertSelectedApiKeyRecord, projectSelectedApiKeyProvenance, unavailable } from "../../harness/SelectedApiKeyProvenance";

export function createPostgresProviderConfigService(
  env: Env,
  userId: string,
  workspaceId: string,
  scopeKey?: string,
  nativeContext?: NativeProviderCredentialContext,
): ProviderConfigService {
  if (nativeContext) {
    const scope = NativeProviderBindingScopeSchema.parse(nativeContext.scope);
    if (scope.userId !== userId || scope.workspaceId !== workspaceId || scope.runId !== scopeKey) {
      throw new Error("Native credential context does not match its provider store scope");
    }
  }
  const databaseConfig = readBrainDatabaseConfig(env);
  const sqlClient = createPostgresSqlClient(
    databaseConfig.connectionString,
    scopeKey,
  );
  const encryptionConfig = getProviderEncryptionConfig(
    env as unknown as Record<string, unknown>,
  );
  const credentialStore = new PostgresCredentialStore(
    sqlClient,
    userId,
    workspaceId,
    encryptionConfig.masterKey,
    encryptionConfig.keyVersion,
    encryptionConfig.previousMasterKey,
  );

  return new ProviderConfigService({
    env,
    userId,
    workspaceId,
    credentialStore,
    ...(nativeContext ? { nativeCredentialResolver: new NativeProviderCredentialResolver({
      context: nativeContext, credentials: credentialStore, env,
    }) } : {}),
    preferenceStore: new PostgresPreferenceStore(
      sqlClient,
      userId,
      workspaceId,
    ),
    modelCacheStore: new PostgresProviderModelCacheStore(sqlClient, userId),
    auditLog: new PostgresProviderAuditLog(sqlClient, userId, workspaceId),
    quotaStore: new PostgresProviderQuotaStore(sqlClient, userId, workspaceId),
    ensureReady: () =>
      runAutomaticMigrations(databaseConfig, sqlClient),
  });
}

function readBrainDatabaseConfig(env: Env): WorkerDatabaseConfig {
  try {
    return readWorkerDatabaseConfig(env);
  } catch (error) {
    if (error instanceof DatabaseConfigurationError) {
      throw new DependencyError(error.message, error.code, false);
    }
    throw error;
  }
}

async function runAutomaticMigrations(
  databaseConfig: WorkerDatabaseConfig,
  client: SqlClient,
): Promise<void> {
  if (databaseConfig.migrationsMode !== "auto") {
    return;
  }

  await runPendingMigrations(client);
}

async function runPendingMigrations(client: SqlClient): Promise<void> {
  const runner = new PostgresMigrationRunner(
    client,
    new PostgresMigrationLedger(),
  );
  await runner.runPending(persistenceMigrations);
}

/** P11 calls the service INSIDE its canonical admission transaction. No new
 * client/transaction, default lookup, driver or host is created here. Existing
 * NativeProviderCredentialResolver/context wiring above remains unchanged. */
export function createPostgresHarnessConnectionService(
  env: Env,
  userId: string,
  workspaceId: string,
  authority: HarnessSelectedAccountAuthority,
  expectedEnvironmentId: string,
): HarnessConnectionService {
  return new HarnessConnectionService(authority,
    createPostgresSelectedApiKeyProjection(env, userId, workspaceId), expectedEnvironmentId);
}

/** Canonical admission/recovery supplies its already-locked immutable tuple.
 * This projection never reads the current conversation picker or opens a client. */
export function createPostgresSelectedApiKeyProjection(
  env: Env,
  userId: string,
  workspaceId: string,
): HarnessSelectedKeyProjection {
  const encryption = getProviderEncryptionConfig(env as unknown as Record<string, unknown>);
  return {
    async projectSelectedApiKey(transaction, selected) {
      if (selected.request.scope.userId !== userId || selected.request.scope.workspaceId !== workspaceId) throw unavailable();
      const credentials = new PostgresCredentialStore(transaction, userId, workspaceId,
        encryption.masterKey, encryption.keyVersion, encryption.previousMasterKey);
      const expected = selected.credential;
      // Existing custody read holds FOR SHARE on the explicit selected row
      // through decrypt, Web Crypto awaits and projection. Never select default.
      const locked = await credentials.getConnectionForAdmission(expected.providerId, expected.connectionId);
      assertSelectedApiKeyRecord(selected, locked);
      const acquired = await credentials.acquireConnection(expected);
      if (!acquired) throw unavailable();
      assertSelectedApiKeyRecord(selected, acquired.record);
      const provenance = await projectSelectedApiKeyProvenance(selected, acquired.record, acquired.secret);
      const current = await credentials.getConnectionForAdmission(expected.providerId, expected.connectionId);
      assertSelectedApiKeyRecord(selected, current);
      if (current.encryptedSecretJson !== acquired.record.encryptedSecretJson ||
        JSON.stringify(current.connectionConfig) !== JSON.stringify(acquired.record.connectionConfig)) throw unavailable();
      return provenance;
    },
  };
}

/** Explicit user-owned metadata for pre-selection setup. No decryption,
 * provider-default lookup, credential lock or independent transaction. */
export function createPostgresHarnessConnectionMetadataService(
  env: Env,
  userId: string,
  workspaceId: string,
  authority: HarnessConnectionMetadataAuthority,
  expectedEnvironmentId: string,
): HarnessConnectionMetadataService {
  const encryption = getProviderEncryptionConfig(env as unknown as Record<string, unknown>);
  return new HarnessConnectionMetadataService(authority, {
    async readConnectionMetadataWithin(transaction, connectionId) {
      const parsedConnectionId = CredentialAcquisitionSchema.shape.connectionId.safeParse(connectionId);
      if (!parsedConnectionId.success) return null;
      const credentials = new PostgresCredentialStore(transaction, userId, workspaceId,
        encryption.masterKey, encryption.keyVersion, encryption.previousMasterKey);
      const record = await credentials.getConnection(parsedConnectionId.data);
      if (!record || record.status !== "connected" || record.deletedAt !== null || record.refreshClaimId !== null) return null;
      if (record.userId !== userId || record.credentialId !== connectionId) throw unavailable();
      return HarnessConnectionMetadataSchema.parse({ connectionId: record.credentialId,
        providerId: record.providerId, credentialKind: record.credentialKind,
        ownerGeneration: record.authOwnerGeneration, tokenMaterialVersion: record.tokenMaterialVersion });
    },
  }, userId, workspaceId, expectedEnvironmentId);
}
