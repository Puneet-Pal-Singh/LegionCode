import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import { fileStorage } from "./protected-storage";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CredentialVault, ProviderConnectionConfig, ProviderId } from "@repo/shared-types";
import {
  credentialStoreUnavailable,
  newCredentialReference,
  openCredential,
  sealCredential,
  parseCredentialProvider,
  parseCredentialReference,
  parseCredentialValue,
} from "./desktop-provider-credential-record";
import {
  sameRuntimeCredentialReference,
  type RuntimeCredentialLease,
  type RuntimeCredentialReference,
  type RuntimeProviderCredential,
} from "./runtime-credentials";

import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "./desktop-private-profile";

const REFERENCE_COLUMNS = "connection_id AS connectionId, owner_generation AS ownerGeneration, token_material_version AS tokenMaterialVersion";

function preparePrivateDatabase(directory: string, databasePath: string): void {
  prepareDesktopPrivateDirectory(directory);
  const uid = process.getuid?.();

  if (!lstatSync(databasePath, { throwIfNoEntry: false })) {
    closeSync(openSync(databasePath, "wx", 0o600));
  }
  // SQLite derives new sidecar permissions from the database. Tighten existing files first.
  for (const path of [databasePath, `${databasePath}-journal`, `${databasePath}-wal`, `${databasePath}-shm`]) {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file && path !== databasePath) continue;
    if (!file?.isFile() || file.nlink !== 1 || (uid !== undefined && file.uid !== uid)) {
      throw credentialStoreUnavailable();
    }
    if (uid !== undefined && (file.mode & 0o7777) !== 0o600) chmodSync(path, 0o600);
  }
}

function readRecord(database: DatabaseSync, providerId: ProviderId) {
  const row = database.prepare(`
    SELECT ${REFERENCE_COLUMNS}, value FROM credential WHERE provider_id = ?
  `).get(providerId);
  if (!row) return null;
  const { value, ...identity } = row;
  const reference = parseCredentialReference({ providerId, ...identity });
  return { reference, credential: openCredential(reference, value) };
}

function readReference(database: DatabaseSync, providerId: ProviderId) {
  const identity = database.prepare(`SELECT ${REFERENCE_COLUMNS} FROM credential WHERE provider_id = ?`).get(providerId);
  return identity ? parseCredentialReference({ providerId, ...identity }) : null;
}

// Run inside the schema transaction, once per profile. Verify every encrypted
// value before committing so unavailable storage cannot strand a partial upgrade.
function upgradeCredentials(database: DatabaseSync) {
  const version = database.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 1) return;
  if (version !== 0) throw credentialStoreUnavailable();
  const rows = database.prepare(`SELECT provider_id AS providerId, ${REFERENCE_COLUMNS}, value FROM credential`).all();
  const update = database.prepare("UPDATE credential SET value = ? WHERE provider_id = ?");
  for (const { value, ...identity } of rows) {
    if (typeof value !== "string") throw credentialStoreUnavailable();
    const reference = parseCredentialReference(identity);
    const credential = parseCredentialValue(reference.providerId, JSON.parse(value));
    const encrypted = sealCredential(reference, credential);
    if (JSON.stringify(openCredential(reference, encrypted)) !== JSON.stringify(credential)) throw credentialStoreUnavailable();
    update.run(encrypted, reference.providerId);
  }
  database.exec("PRAGMA user_version = 1");
}

function insertCredential(database: DatabaseSync, reference: RuntimeCredentialReference, value: RuntimeProviderCredential): void {
  database.prepare(`
    INSERT INTO credential (provider_id, connection_id, owner_generation, token_material_version, value)
    VALUES (?, ?, ?, ?, ?)
  `).run(reference.providerId, reference.connectionId, reference.ownerGeneration, reference.tokenMaterialVersion, sealCredential(reference, value));
}

function inTransaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

/** Sole credential store for the Desktop main process and its private runtime broker. */
export class DesktopProviderCredentialStore implements CredentialVault {
  readonly surface = "desktop" as const;
  private database: DatabaseSync | undefined;
  private readonly directory: string;
  // The primary Electron instance owns mutations. Each admitted mutation fences older leases.
  private mutationRevision = 0;

  constructor(userData: string) {
    this.directory = getDesktopProtectedProfilePath(userData);
  }

  async status(providerId: ProviderId): Promise<"present" | "missing" | "unavailable"> {
    try {
      return await this.isConnected(providerId) ? "present" : "missing";
    } catch {
      return "unavailable";
    }
  }

  async listConnectedProviders(): Promise<ProviderId[]> {
    return this.withDatabase((database) => database.prepare(`
      SELECT provider_id AS providerId, ${REFERENCE_COLUMNS} FROM credential ORDER BY rowid
    `).all().map(row => parseCredentialReference(row).providerId));
  }

  async setCredential(providerId: ProviderId, apiKey: string, connectionConfig?: ProviderConnectionConfig): Promise<void> {
    parseCredentialProvider(providerId);
    const value = parseCredentialValue(providerId, { apiKey, connectionConfig });
    this.mutate((database) => {
      const reference = readReference(database, providerId);
      if (!reference) {
        insertCredential(database, newCredentialReference(providerId), value);
        return;
      }
      const version = reference.tokenMaterialVersion + 1;
      if (!Number.isSafeInteger(version)) throw credentialStoreUnavailable();
      database.prepare("UPDATE credential SET token_material_version = ?, value = ? WHERE provider_id = ?")
        .run(version, sealCredential({ ...reference, tokenMaterialVersion: version }, value), providerId);
    });
  }

  async deleteCredential(providerId: ProviderId): Promise<void> {
    parseCredentialProvider(providerId);
    this.mutate((database) => {
      database.prepare("DELETE FROM credential WHERE provider_id = ?").run(providerId);
    });
  }

  async getApiKey(providerId: ProviderId): Promise<string | null> {
    return this.getRecord(providerId)?.credential.apiKey ?? null;
  }

  async getConnectionConfig(providerId: ProviderId): Promise<ProviderConnectionConfig | undefined> {
    return this.getRecord(providerId)?.credential.connectionConfig;
  }

  async isConnected(providerId: ProviderId): Promise<boolean> {
    return (await this.captureRuntimeCredentialReference(providerId)) !== null;
  }

  async captureRuntimeCredentialReference(providerId: ProviderId, signal?: AbortSignal): Promise<RuntimeCredentialReference | null> {
    parseCredentialProvider(providerId);
    this.assertCanDeliver(signal);
    const reference = this.withDatabase(database => readReference(database, providerId));
    this.assertCanDeliver(signal);
    return reference ? Object.freeze(reference) : null;
  }

  /** Discovery uses a provider id. Admitted inference supplies its captured reference. */
  async acquireRuntimeCredentialLease(expected: RuntimeCredentialReference | ProviderId, signal?: AbortSignal): Promise<RuntimeCredentialLease> {
    const reference = typeof expected === "string" ? null : parseCredentialReference(expected);
    const providerId = reference?.providerId ?? parseCredentialProvider(expected);
    const revision = this.mutationRevision;
    this.assertCanDeliver(signal);
    const record = this.getRecord(providerId);
    if (reference && (!record || !sameRuntimeCredentialReference(record.reference, reference))) {
      throw credentialStoreUnavailable();
    }
    const database = this.database;
    const canDeliver = () =>
      !signal?.aborted && this.database === database && revision === this.mutationRevision &&
      revision < Number.MAX_SAFE_INTEGER;
    if (!canDeliver()) throw credentialStoreUnavailable();
    if (record?.credential.connectionConfig) Object.freeze(record.credential.connectionConfig);
    return Object.freeze({
      credential: record ? Object.freeze(record.credential) : null,
      ...(record ? { reference: Object.freeze(record.reference) } : {}),
      canDeliver,
    });
  }

  private assertCanDeliver(signal?: AbortSignal): void {
    if (signal?.aborted || this.mutationRevision >= Number.MAX_SAFE_INTEGER) throw credentialStoreUnavailable();
  }

  private getRecord(providerId: ProviderId) {
    parseCredentialProvider(providerId);
    return this.withDatabase((database) => readRecord(database, providerId));
  }

  private mutate(operation: (database: DatabaseSync) => void): void {
    this.assertCanDeliver();
    this.withDatabase((database) => {
      this.mutationRevision += 1;
      inTransaction(database, () => operation(database));
    });
  }

  private withDatabase<T>(operation: (database: DatabaseSync) => T): T {
    try {
      this.database ??= this.openDatabase();
      return operation(this.database);
    } catch {
      const database = this.database;
      this.database = undefined;
      try {
        // Closing also discards a transaction if SQLite could not roll it back.
        database?.close();
      } catch {
        // Fail closed even if SQLite cannot release the failed connection.
      }
      // Native SQL and validation errors can contain credential material.
      throw credentialStoreUnavailable();
    }
  }

  private openDatabase(): DatabaseSync {
    const databasePath = join(this.directory, fileStorage ? "credentials-v2.sqlite" : "credentials.sqlite");
    preparePrivateDatabase(this.directory, databasePath);
    const database = new DatabaseSync(databasePath, { timeout: 0 });
    try {
      if (database.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete") {
        throw credentialStoreUnavailable();
      }
      database.exec(`
        PRAGMA synchronous = EXTRA;
        PRAGMA secure_delete = ON;
        PRAGMA temp_store = MEMORY;
        PRAGMA trusted_schema = OFF;
      `);

      inTransaction(database, () => {
        database.exec(`
          CREATE TABLE IF NOT EXISTS credential (
            provider_id TEXT PRIMARY KEY NOT NULL,
            connection_id TEXT NOT NULL,
            owner_generation INTEGER NOT NULL,
            token_material_version INTEGER NOT NULL,
            value TEXT NOT NULL CHECK (json_valid(value))
          ) STRICT;
        `);
        upgradeCredentials(database);
      });

      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }
}
