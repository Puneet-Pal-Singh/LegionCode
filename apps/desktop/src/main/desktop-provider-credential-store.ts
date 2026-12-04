import { chmodSync, closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CredentialVault, ProviderConnectionConfig, ProviderId } from "@repo/shared-types";
import {
  readLegacyCredentials,
  retireLegacyCredentials,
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

import type { DesktopCredentialMigration } from "../shared/desktop-api";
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

/** Sole credential store for the Desktop main process and its private runtime broker. */
export class DesktopProviderCredentialStore implements CredentialVault {
  private migrationStatus: DesktopCredentialMigration = "ready";
  readonly surface = "desktop" as const;
  private database: DatabaseSync | undefined;
  private readonly directory: string;
  // The primary Electron instance owns mutations. Each admitted mutation fences older leases.
  private mutationRevision = 0;

  constructor(userData: string, private readonly decryptLegacy: LegacyCredentialDecrypt) {
    this.directory = getDesktopProtectedProfilePath(userData);
  }

  getMigrationStatus(): DesktopCredentialMigration {
    this.withDatabase(() => undefined);
    return this.migrationStatus;
  }

  importLegacyVault(): void {
    this.assertCanDeliver();
    this.withDatabase((database) => {
      if (this.migrationStatus === "ready") return;
      this.mutationRevision += 1;
      database.prepare("INSERT OR IGNORE INTO legacy_import_approval (id) VALUES (1)").run();
      this.migrateLegacy(database);
    });
  }

  keepLegacyVault(): void {
    this.withDatabase((database) => {
      if (this.migrationStatus === "ready") return;
      inTransaction(database, () => this.markImportFinished(database, null));
      this.migrationStatus = "ready";
    });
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
    this.mutate(providerId, (database) => {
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
    this.mutate(providerId, (database) => {
      if (readRecord(database, providerId)) database.prepare("DELETE FROM credential WHERE provider_id = ?").run(providerId);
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
    if (identity) return Object.freeze(parseCredentialReference({ providerId, ...identity }));
    this.assertLegacyEntryAvailable(providerId);
    return null;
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
    const record = this.withDatabase((database) => readRecord(database, providerId));
    if (!record) this.assertLegacyEntryAvailable(providerId);
    return record;
  }

  private assertLegacyEntryAvailable(providerId: ProviderId): void {
    if (
      this.migrationStatus === "unreadable" || this.migrationStatus === "awaiting-approval" ||
      (this.migrationStatus === "needs-retry" && this.withDatabase((database) => database.prepare(
        "SELECT 1 FROM legacy_import_progress WHERE provider_id = ? AND state = 'pending'",
      ).get(providerId)))
    ) throw credentialStoreUnavailable();
  }

  private mutate(providerId: ProviderId, operation: (database: DatabaseSync) => void): void {
    this.assertCanDeliver();
    this.withDatabase(() => undefined);
    if (this.migrationStatus === "unreadable" || this.migrationStatus === "awaiting-approval") {
      throw credentialStoreUnavailable();
    }
    this.mutationRevision += 1;
    const finished = this.withDatabase((database) => inTransaction(database, () => {
      operation(database);
      if (this.migrationStatus !== "needs-retry") return false;
      database.prepare("UPDATE legacy_import_progress SET state = 'superseded' WHERE provider_id = ? AND state = 'pending'").run(providerId);
      if (database.prepare("SELECT 1 FROM legacy_import_progress WHERE state = 'pending' LIMIT 1").get()) return false;
      // Explicit replacements and disconnects preserve the old encrypted file.
      this.markImportFinished(database, null);
      return true;
    }));
    if (finished) this.migrationStatus = "ready";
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

      inTransaction(database, () => database.exec(`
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
          CREATE TABLE IF NOT EXISTS legacy_import_approval (
            id INTEGER PRIMARY KEY CHECK (id = 1)
          ) STRICT;
          CREATE TABLE IF NOT EXISTS legacy_import_progress (
            provider_id TEXT PRIMARY KEY NOT NULL,
            source_hash TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('pending', 'imported', 'superseded'))
          ) STRICT;
        `));

      this.migrateLegacy(database);
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  private markImportFinished(database: DatabaseSync, sourceHash: string | null): void {
    database.prepare("INSERT INTO legacy_import (id, source_hash) VALUES (1, ?)").run(sourceHash);
    database.exec("DELETE FROM legacy_import_progress; DELETE FROM legacy_import_approval");
  }

  private migrateLegacy(database: DatabaseSync): void {
    const legacyPath = join(this.directory, "credentials.enc.json");
    const imported = database.prepare("SELECT source_hash AS sourceHash FROM legacy_import WHERE id = 1").get();
    if (imported) {
      const { sourceHash } = imported;
      if (sourceHash !== null && typeof sourceHash !== "string") throw credentialStoreUnavailable();
      this.migrationStatus = "ready";
      retireLegacyCredentials(legacyPath, sourceHash);
      return;
    }

    const progress = database.prepare("SELECT provider_id, source_hash, state FROM legacy_import_progress").all();
    if (!database.prepare("SELECT 1 FROM legacy_import_approval WHERE id = 1").get()) {
      if (progress.length || lstatSync(legacyPath, { throwIfNoEntry: false })) {
        this.migrationStatus = "awaiting-approval";
        return;
      }
      inTransaction(database, () => this.markImportFinished(database, null));
      this.migrationStatus = "ready";
      return;
    }

    const firstHash = progress[0]?.source_hash;
    const settled = new Set(progress.filter((row) => row.state !== "pending").map((row) => parseCredentialProvider(row.provider_id)));
    let incoming: ReturnType<typeof readLegacyCredentials>;
    try {
      incoming = readLegacyCredentials(legacyPath, this.decryptLegacy, settled, typeof firstHash === "string" ? firstHash : undefined);
    } catch {
      this.migrationStatus = "unreadable";
      return;
    }
    const { sourceHash, records, pending } = incoming;
    const keepSource = progress.some((row) => row.state === "superseded");
    const retirementHash = inTransaction(database, () => {
      const track = database.prepare(`
        INSERT INTO legacy_import_progress (provider_id, source_hash, state) VALUES (?, ?, ?)
        ON CONFLICT(provider_id) DO UPDATE SET state = excluded.state
      `);
      for (const { reference, credential } of records) {
        insertCredential(database, reference, credential);
        const saved = readRecord(database, reference.providerId);
        if (!saved || !sameRuntimeCredentialReference(saved.reference, reference) ||
            JSON.stringify(saved.credential) !== JSON.stringify(credential)) throw credentialStoreUnavailable();
        if (pending.length) track.run(reference.providerId, sourceHash, "imported");
      }
      if (pending.length) {
        for (const providerId of pending) track.run(providerId, sourceHash, "pending");
        return null;
      }
      const hash = keepSource ? null : sourceHash;
      this.markImportFinished(database, hash);
      return hash;
    });
    this.migrationStatus = pending.length ? "needs-retry" : "ready";
    retireLegacyCredentials(legacyPath, retirementHash);
  }

}
