import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CredentialVault, ProviderConnectionConfig, ProviderId } from "@repo/shared-types";
import {
  hasLegacyCredentialFile,
  readLegacyCredentials,
  type LegacyCredentialDecrypt,
} from "./desktop-legacy-credential-import";
import {
  credentialStoreUnavailable,
  newCredentialReference,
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

const REFERENCE_COLUMNS = "connection_id AS connectionId, owner_generation AS ownerGeneration, token_material_version AS tokenMaterialVersion";

function preparePrivateDatabase(directory: string, databasePath: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const location = lstatSync(directory);
  const uid = process.getuid?.();
  if (!location.isDirectory() || (uid !== undefined && location.uid !== uid)) throw credentialStoreUnavailable();
  // On Windows the Electron profile directory supplies the inherited ACL.
  if (uid !== undefined && (location.mode & 0o7777) !== 0o700) chmodSync(directory, 0o700);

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
  if (typeof value !== "string") throw credentialStoreUnavailable();
  return {
    reference: parseCredentialReference({ providerId, ...identity }),
    credential: parseCredentialValue(providerId, JSON.parse(value)),
  };
}

function insertCredential(database: DatabaseSync, reference: RuntimeCredentialReference, value: RuntimeProviderCredential): void {
  database.prepare(`
    INSERT INTO credential (provider_id, connection_id, owner_generation, token_material_version, value)
    VALUES (?, ?, ?, ?, ?)
  `).run(reference.providerId, reference.connectionId, reference.ownerGeneration, reference.tokenMaterialVersion, JSON.stringify(value));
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

function legacyImportCompleted(database: DatabaseSync): boolean {
  // Earlier builds recorded NULL when the legacy file was absent.
  return database.prepare("SELECT 1 FROM legacy_import WHERE id = 1 AND source_hash IS NOT NULL").get() !== undefined;
}

function legacyImportExcludedProviders(database: DatabaseSync): Set<ProviderId> {
  return new Set(database.prepare(`
    SELECT provider_id FROM credential
    UNION SELECT provider_id FROM legacy_import_exclusion
  `).all().map(({ provider_id }) => parseCredentialProvider(provider_id)));
}

/** Sole credential store for the Desktop main process and its private runtime broker. */
export class DesktopProviderCredentialStore implements CredentialVault {
  readonly surface = "desktop" as const;
  private database: DatabaseSync | undefined;
  private readonly directory: string;
  private readonly legacyPath: string;
  // The primary Electron instance owns mutations. Each admitted mutation fences older leases.
  private mutationRevision = 0;

  constructor(userData: string, private readonly openLegacyDecrypt: () => LegacyCredentialDecrypt) {
    this.directory = join(userData, "provider-credentials");
    this.legacyPath = join(this.directory, "credentials.enc.json");
  }

  legacyImportAvailable(): boolean {
    return hasLegacyCredentialFile(this.legacyPath) &&
      this.withDatabase((database) => !legacyImportCompleted(database));
  }

  /** Called only by the explicit Settings action. The original vault stays untouched. */
  importLegacyCredentials(): { count: number; remaining: number } | null {
    if (!hasLegacyCredentialFile(this.legacyPath)) return null;
    this.assertCanDeliver();
    // The passive Settings status initialized this connection before offering
    // import. An unsuccessful action must never create or upgrade a database.
    const database = this.database;
    if (!database) throw credentialStoreUnavailable();
    if (legacyImportCompleted(database)) return null;
    const excluded = legacyImportExcludedProviders(database);

    const batch = readLegacyCredentials(
      this.legacyPath, this.openLegacyDecrypt, (providerId) => !excluded.has(providerId),
    );
    if (!batch) return null;
    const { records, sourceHash, remaining } = batch;
    if (!records.length) return { count: 0, remaining };

    this.assertCanDeliver();
    if (this.database !== database) throw credentialStoreUnavailable();
    const count = this.withDatabase((database) => inTransaction(database, () => {
      if (legacyImportCompleted(database)) return null;
      const current = legacyImportExcludedProviders(database);
      let imported = 0;
      for (const { reference, credential } of records) {
        if (current.has(reference.providerId)) continue;
        insertCredential(database, reference, credential);
        imported += 1;
      }
      if (imported > 0 && remaining === 0) {
        database.prepare(`
          INSERT INTO legacy_import (id, source_hash) VALUES (1, ?)
          ON CONFLICT (id) DO UPDATE SET source_hash = excluded.source_hash
        `).run(sourceHash);
      }
      return imported;
    }));
    if (count === null) return null;
    if (count > 0) this.mutationRevision += 1;
    return { count, remaining };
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
      SELECT provider_id AS providerId, ${REFERENCE_COLUMNS}, value FROM credential ORDER BY rowid
    `).all().map(({ value, ...reference }) => {
      const { providerId } = parseCredentialReference(reference);
      if (typeof value !== "string") throw credentialStoreUnavailable();
      parseCredentialValue(providerId, JSON.parse(value));
      return providerId;
    }));
  }

  async setCredential(providerId: ProviderId, apiKey: string, connectionConfig?: ProviderConnectionConfig): Promise<void> {
    parseCredentialProvider(providerId);
    const value = parseCredentialValue(providerId, { apiKey, connectionConfig });
    this.mutate((database) => {
      const record = readRecord(database, providerId);
      if (!record) {
        insertCredential(database, newCredentialReference(providerId), value);
        return;
      }
      const version = record.reference.tokenMaterialVersion + 1;
      if (!Number.isSafeInteger(version)) throw credentialStoreUnavailable();
      database.prepare("UPDATE credential SET token_material_version = ?, value = ? WHERE provider_id = ?")
        .run(version, JSON.stringify(value), providerId);
    });
  }

  async deleteCredential(providerId: ProviderId): Promise<void> {
    parseCredentialProvider(providerId);
    this.mutate((database) => {
      if (readRecord(database, providerId)) database.prepare("DELETE FROM credential WHERE provider_id = ?").run(providerId);
      if (!legacyImportCompleted(database)) {
        database.prepare("INSERT OR IGNORE INTO legacy_import_exclusion (provider_id) VALUES (?)").run(providerId);
      }
    });
  }

  async getApiKey(providerId: ProviderId): Promise<string | null> {
    return this.getRecord(providerId)?.credential.apiKey ?? null;
  }

  async getConnectionConfig(providerId: ProviderId): Promise<ProviderConnectionConfig | undefined> {
    return this.getRecord(providerId)?.credential.connectionConfig;
  }

  async isConnected(providerId: ProviderId): Promise<boolean> {
    return this.getRecord(providerId) !== null;
  }

  async captureRuntimeCredentialReference(providerId: ProviderId, signal?: AbortSignal): Promise<RuntimeCredentialReference | null> {
    parseCredentialProvider(providerId);
    this.assertCanDeliver(signal);
    const identity = this.withDatabase((database) => database.prepare(`
      SELECT ${REFERENCE_COLUMNS} FROM credential WHERE provider_id = ?
    `).get(providerId));
    this.assertCanDeliver(signal);
    return identity ? Object.freeze(parseCredentialReference({ providerId, ...identity })) : null;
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
    this.mutationRevision += 1;
    this.withDatabase((database) => inTransaction(database, () => operation(database)));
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
    const databasePath = join(this.directory, "credentials.sqlite");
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
          CREATE TABLE IF NOT EXISTS legacy_import (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            source_hash TEXT
          ) STRICT;
          CREATE TABLE IF NOT EXISTS legacy_import_exclusion (
            provider_id TEXT PRIMARY KEY NOT NULL
          ) STRICT;
        `);
      });

      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }
}
