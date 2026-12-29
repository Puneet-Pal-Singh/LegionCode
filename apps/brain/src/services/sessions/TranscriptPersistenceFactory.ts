import {
  DatabaseConfigurationError,
  persistenceMigrations,
  PostgresMigrationLedger,
  PostgresMigrationRunner,
  PostgresLifecycleEventStore,
  PostgresTranscriptRepository,
  PostgresTurnAdmissionRepository,
  readWorkerDatabaseConfig,
  withPostgresSqlClient,
  type DatabaseMigrationsMode,
  type LifecycleEventStore,
  type SqlClient,
  type TranscriptRepository,
  type WorkerDatabaseConfig,
} from "@repo/persistence";
import { DependencyError } from "../../domain/errors";
import type { Env } from "../../types/ai";

let autoMigrationRun: Promise<void> | null = null;

export interface ContextReaders {
  readTranscriptPage: TranscriptRepository["listTranscript"];
  replayLifecyclePage: LifecycleEventStore["replay"];
  contextAdmissions?: PostgresTurnAdmissionRepository["contextAdmissions"];
  replayStarts?: PostgresLifecycleEventStore["replayStarts"];
}

/** Reuse one client through pagination, then release it before attachment
 * downloads or model execution. Preserve independent repository overrides. */
export async function withContextReaders<T>(
  env: Env,
  overrides: Partial<ContextReaders>,
  read: (readers: ContextReaders) => Promise<T>,
): Promise<T> {
  const transcript = env.AUTH_TRANSCRIPT_REPOSITORY;
  const events = env.AUTH_LIFECYCLE_EVENT_STORE;
  const readTranscriptPage = overrides.readTranscriptPage ?? transcript?.listTranscript.bind(transcript);
  const replayLifecyclePage = overrides.replayLifecyclePage ?? events?.replay.bind(events);
  if (readTranscriptPage && replayLifecyclePage) {
    return read({ readTranscriptPage, replayLifecyclePage, contextAdmissions: overrides.contextAdmissions, replayStarts: overrides.replayStarts });
  }
  return withSharedPersistenceClient(env, (client) => {
    const repository = new PostgresTranscriptRepository(client);
    const store = new PostgresLifecycleEventStore(client);
    const admissions = new PostgresTurnAdmissionRepository(client);
    return read({
      contextAdmissions: overrides.contextAdmissions ?? admissions.contextAdmissions.bind(admissions),
      readTranscriptPage: readTranscriptPage ?? repository.listTranscript.bind(repository),
      replayLifecyclePage: replayLifecyclePage ?? store.replay.bind(store),
      replayStarts: replayLifecyclePage ? overrides.replayStarts : store.replayStarts.bind(store),
    });
  });
}

export async function withTranscriptRepository<T>(
  env: Env,
  callback: (repository: TranscriptRepository) => Promise<T>,
): Promise<T> {
  if (env.AUTH_TRANSCRIPT_REPOSITORY) {
    return await callback(env.AUTH_TRANSCRIPT_REPOSITORY);
  }

  return await withSharedPersistenceClient(env, async (client) =>
    callback(new PostgresTranscriptRepository(client)),
  );
}

/** Provides one migration-ready database connection to a composed persistence owner. */
export async function withSharedPersistenceClient<T>(
  env: Env,
  callback: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const databaseConfig = readBrainDatabaseConfig(env);
  return await withPostgresSqlClient(
    databaseConfig.connectionString,
    async (client) => {
      await runAutomaticMigrations(databaseConfig.migrationsMode, client);
      return await callback(client);
    },
  );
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
  migrationsMode: DatabaseMigrationsMode,
  client: SqlClient,
): Promise<void> {
  if (migrationsMode !== "auto") {
    return;
  }

  autoMigrationRun ??= runPendingMigrations(client).catch((error: unknown) => {
    autoMigrationRun = null;
    throw error;
  });
  await autoMigrationRun;
}

async function runPendingMigrations(client: SqlClient): Promise<void> {
  const runner = new PostgresMigrationRunner(
    client,
    new PostgresMigrationLedger(),
  );
  await runner.runPending(persistenceMigrations);
}
