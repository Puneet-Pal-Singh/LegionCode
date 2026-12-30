import { assertWriterRetry, MAX_SESSION_WRITERS, SessionWriterConflictError, validateWriter } from "./sessionWriter.js";
import {
  lockOwnedArchivedSession,
  prepareOwnedSessionUnarchive,
} from "./sessionArchive.js";
import type { ChatTitleSource, JsonValue } from "@repo/shared-types";
import { z } from "zod";
import { ActivityContextSchema, CloudDispatchSchema, HostedWriterSchema, TurnIdSchema } from "@repo/platform-protocol";

import type { SqlClient, SqlRow, SqlValue } from "../sql.js";
import type {
  AppendExistingTranscriptMessageInput,
  AppendTranscriptMessageInput,
  EnsureTranscriptSessionInput,
  ListSessionsResult,
  ListTranscriptInput,
  ListTranscriptResult,
  LegacyHistoryImportInput,
  LegacyHistoryImportMessage,
  LegacyHistoryImportRecord,
  LegacyHistoryImportResult,
  SessionRecord,
  SessionScope,
  SessionScopeLookup,
  TaskRecord,
  TranscriptMessagePartRecord,
  TranscriptMessagePartType,
  TranscriptMessageRecord,
  TranscriptMessageRole,
  TranscriptRepository,
} from "./types.js";
import { InvalidTranscriptSnapshotError as InvalidSnapshotError } from "./types.js";
import {
  assertHasParts,
  firstSequence,
  lastSequence,
} from "./transcriptUtils.js";

interface Clock {
  now(): Date;
}

interface TranscriptRow extends SqlRow {
  task_id?: string;
  task_user_id?: string;
  task_workspace_id?: string | null;
  task_title?: string;
  task_status?: string;
  task_created_at?: string | Date;
  task_updated_at?: string | Date;
  task_archived_at?: string | Date | null;
  session_id?: string;
  session_user_id?: string;
  session_workspace_id?: string | null;
  session_thread_id?: string | null;
  session_task_id?: string;
  writer?: unknown;
  session_title?: string;
  title_source?: string;
  cloud_dispatch?: unknown;
  title_version?: number | string;
  title_status?: "pending" | "ready" | "failed";
  repository?: string | null;
  active_run_id?: string | null;
  latest_run_id?: string | null;
  activity_harness?: string | null;
  mode?: string;
  session_status?: string;
  waiting_for_input_turn_id?: string | null;
  pinned_at?: string | Date | null;
  archived_at?: string | Date | null;
  session_created_at?: string | Date;
  session_updated_at?: string | Date;
  message_id?: string;
  run_id?: string | null;
  role?: string;
  client_message_id?: string | null;
  message_created_at?: string | Date;
  part_id?: string;
  part_type?: string;
  session_sequence?: number | string;
  content_json?: string;
  part_created_at?: string | Date;
  last_sequence?: number | string;
  admission_turn_id?: string | null;
  admission_thread_id?: string | null;
  admission_run_attempt_id?: string | null;
  admission_revision_of_turn_id?: string | null;
  canonical_turn_id?: string | null;
  canonical_run_attempt_id?: string | null;
  canonical_item_id?: string | null;
  canonical_phase?: string | null;
}

interface LegacyReceiptRow extends TranscriptRow {
  source_kind?: string;
  source_do_id?: string | null;
  source_instance?: string;
  source_sha256?: string;
  inventory_sha256?: string;
  inventory_cutoff?: string | Date;
  github_subject?: string;
  user_id?: string;
  session_id?: string;
  destination_refs?: JsonValue | string;
  source_raw?: Uint8Array;
}

interface LegacyDestinationRow extends SqlRow {
  message_id?: string;
  message_session_id?: string;
  message_role?: string;
  message_client_message_id?: string | null;
  message_dedupe_key?: string;
  message_created_at?: string | Date;
  part_id?: string | null;
  part_session_id?: string | null;
  part_message_id?: string | null;
  part_type?: string | null;
  part_session_sequence?: number | string;
  part_content_json?: JsonValue;
  part_created_at?: string | Date | null;
}

interface LegacyDestinationPartRef {
  sourcePartId: string | null;
  sourceToolCallId: string | null;
  partId: string;
}

interface LegacyDestinationMessageRef {
  sourceMessageId: string | null;
  messageId: string;
  parts: LegacyDestinationPartRef[];
}

interface LegacyDestinationRefs {
  sourceProjectionSha256: string;
  sourceConversationId: string | null;
  messages: LegacyDestinationMessageRef[];
}

const systemClock: Clock = {
  now: () => new Date(),
};

export class PostgresTranscriptRepository implements TranscriptRepository {
  constructor(
    private readonly client: SqlClient,
    private readonly clock: Clock = systemClock,
    private readonly skipTxWrap = false,
  ) {}

  async ensureSession(
    input: EnsureTranscriptSessionInput,
  ): Promise<SessionRecord> {
    if (this.skipTxWrap) {
      return await ensureSessionWithClient(
        this.client,
        input,
        this.clock.now(),
      );
    }
    return await this.client.transaction(async (tx) =>
      ensureSessionWithClient(tx, input, this.clock.now()),
    );
  }

  async appendMessage(
    input: AppendTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord> {
    if (this.skipTxWrap) {
      await ensureSessionWithClient(this.client, input, this.clock.now());
      return await appendMessageWithClient(
        this.client,
        input,
        this.clock.now(),
      );
    }
    return await this.client.transaction(async (tx) => {
      await ensureSessionWithClient(tx, input, this.clock.now());
      return await appendMessageWithClient(tx, input, this.clock.now());
    });
  }

  async updateAutomatedSessionTitle(input: {
    userId: string;
    sessionId: string;
    title: string;
    titleSource: "preview" | "generated";
    titleStatus?: "pending" | "ready" | "failed";
    expectedTitleVersion?: number;
    initialOnly?: boolean;
  }): Promise<SessionRecord | null> {
    return await updateSessionWithClient(
      this.client,
      UPDATE_GENERATED_SESSION_TITLE_SQL,
      [
        input.userId,
        input.sessionId,
        input.title,
        input.titleSource,
        this.clock.now(),
        input.expectedTitleVersion ?? null,
        input.initialOnly ?? false,
        input.titleStatus ?? "ready",
      ],
    );
  }

  async updateSessionStatus(input: {
    userId: string;
    sessionId: string;
    status: SessionRecord["status"];
  }): Promise<SessionRecord | null> {
    return await updateSessionWithClient(
      this.client,
      UPDATE_SESSION_STATUS_SQL,
      [input.userId, input.sessionId, input.status, this.clock.now()],
    );
  }

  async renameSessionTitle(input: {
    userId: string;
    sessionId: string;
    title: string;
    titleSource: "user";
  }): Promise<SessionRecord | null> {
    return await updateSessionWithClient(
      this.client,
      RENAME_SESSION_TITLE_SQL,
      [input.userId, input.sessionId, input.title, this.clock.now()],
    );
  }

  async pinSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    return await updateSessionWithClient(this.client, PIN_SESSION_SQL, [
      userId,
      sessionId,
      this.clock.now(),
    ]);
  }

  async unpinSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    return await updateSessionWithClient(this.client, UNPIN_SESSION_SQL, [
      userId,
      sessionId,
      this.clock.now(),
    ]);
  }

  async archiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    return await updateSessionWithClient(this.client, ARCHIVE_SESSION_SQL, [
      userId,
      sessionId,
      this.clock.now(),
    ]);
  }

  async unarchiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    const now = this.clock.now();
    const restore = async (client: SqlClient): Promise<SessionRecord | null> => {
      if (!await prepareOwnedSessionUnarchive(client, userId, sessionId, now)) return null;
      return await updateSessionWithClient(client, UNARCHIVE_SESSION_SQL, [userId, sessionId, now]);
    };
    return this.skipTxWrap ? await restore(this.client) : await this.client.transaction(restore);
  }

  async deleteArchivedSession(
    userId: string,
    sessionId: string,
  ): Promise<boolean> {
    if (this.skipTxWrap) {
      return await deleteArchivedSessionWithClient(
        this.client,
        userId,
        sessionId,
      );
    }
    return await this.client.transaction((tx) =>
      deleteArchivedSessionWithClient(tx, userId, sessionId),
    );
  }

  async appendMessageToExistingSession(
    input: AppendExistingTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord> {
    if (this.skipTxWrap) {
      await assertSessionExists(this.client, input.sessionId);
      return await appendMessageWithClient(
        this.client,
        input,
        this.clock.now(),
      );
    }
    return await this.client.transaction(async (tx) => {
      await assertSessionExists(tx, input.sessionId);
      return await appendMessageWithClient(tx, input, this.clock.now());
    });
  }

  /** Operator-only path for one reviewed, fixed legacy inventory. */
  async importLegacyHistoryInventory(
    input: LegacyHistoryImportInput,
  ): Promise<LegacyHistoryImportResult> {
    validateLegacyImport(input);
    for (const record of input.records) {
      if (await hashBytes(record.sourceRaw) !== record.sourceSha256) {
        throw new Error(`Legacy history source hash does not match original bytes: ${record.sourceStorageKey}`);
      }
    }
    return await this.client.transaction(async (tx) => {
      await assertLegacyGitHubOwner(tx, input.githubSubject, input.userId);
      const result: LegacyHistoryImportResult = {
        importedRecords: 0,
        duplicateRecords: 0,
        importedMessages: 0,
        importedParts: 0,
        sessions: [],
      };
      const sessionBySourceInstance = new Map<string, string>();
      const destinationBySourceInstance = new Map<
        string,
        LegacyHistoryImportResult["sessions"][number]
      >();

      for (const record of input.records) {
        const projectionSha256 = await hashBytes(
          new TextEncoder().encode(JSON.stringify({
            sourceConversationId: record.sourceConversationId,
            messages: record.messages,
          })),
        );
        const existing = await tx.query<LegacyReceiptRow>(
          FIND_LEGACY_RECEIPT_SQL,
          [
            input.sourceEnvironment,
            input.sourceNamespace,
            record.sourceKind,
            record.sourceInstance,
            record.sourceStorageKey,
          ],
        );
        const receipt = existing.rows[0];
        if (receipt) {
          const sameRaw = bytesEqual(receipt.source_raw, record.sourceRaw);
          const refs = readLegacyDestinationRefs(receipt.destination_refs);
          if (
            !sameRaw ||
            receipt.source_kind !== record.sourceKind ||
            receipt.source_do_id !== record.sourceDoId ||
            receipt.source_instance !== record.sourceInstance ||
            receipt.source_sha256 !== record.sourceSha256 ||
            receipt.inventory_sha256 !== input.inventorySha256 ||
            !sameInstant(receipt.inventory_cutoff, input.inventoryCutoff) ||
            receipt.github_subject !== input.githubSubject ||
            receipt.user_id !== input.userId ||
            refs?.sourceProjectionSha256 !== projectionSha256 ||
            refs?.sourceConversationId !== record.sourceConversationId
          ) {
            throw new Error(
              `Legacy history receipt conflict for ${record.sourceDoId}/${record.sourceStorageKey}`,
            );
          }
          const sessionId = requireString(receipt.session_id, "legacy receipt session_id");
          await assertLegacyDestinationMatches(tx, {
            sessionId,
            userId: input.userId,
            sourceInstance: record.sourceInstance,
            sourceStorageKey: record.sourceStorageKey,
            messages: record.messages,
            refs,
          });
          const sourceInstanceKey = legacySourceGroupKey(record);
          const mappedSessionId = sessionBySourceInstance.get(sourceInstanceKey);
          if (mappedSessionId && mappedSessionId !== sessionId) {
            throw new Error(`Legacy history rows map to conflicting sessions for source ${record.sourceInstance}`);
          }
          sessionBySourceInstance.set(sourceInstanceKey, sessionId);
          destinationBySourceInstance.set(sourceInstanceKey, {
            sourceKind: record.sourceKind,
            sourceInstance: record.sourceInstance,
            sourceConversationId: record.sourceConversationId,
            sessionId,
          });
          result.duplicateRecords += 1;
          continue;
        }

        const sourceInstanceKey = legacySourceGroupKey(record);
        let sessionId = sessionBySourceInstance.get(sourceInstanceKey);
        if (!sessionId) {
          sessionId = crypto.randomUUID();
          await createLegacyRecoverySession(tx, {
            sessionId,
            userId: input.userId,
            title: input.sessionTitle,
            now: this.clock.now(),
          });
          sessionBySourceInstance.set(sourceInstanceKey, sessionId);
        }

        const destinationRefs = await insertLegacyMessages(tx, {
          sessionId,
          sourceInstance: record.sourceInstance,
          sourceStorageKey: record.sourceStorageKey,
          messages: record.messages,
          now: this.clock.now(),
        });
        const receiptRefs = {
          sourceProjectionSha256: projectionSha256,
          sourceConversationId: record.sourceConversationId,
          sourceAssociation: record.sourceKind === "local_wrangler_sqlite" ? "unknown" : "legacy_do",
          messages: destinationRefs,
        };
        await tx.query(
          INSERT_LEGACY_RECEIPT_SQL,
          [
            input.sourceEnvironment,
            input.sourceNamespace,
            record.sourceDoId,
            record.sourceKind,
            record.sourceInstance,
            record.sourceStorageKey,
            input.inventorySha256,
            input.inventoryCutoff,
            record.sourceSha256,
            input.githubSubject,
            input.userId,
            sessionId,
            JSON.stringify(receiptRefs),
            record.sourceCreatedAt,
            record.sourceRaw,
          ],
        );
        result.importedRecords += 1;
        result.importedMessages += record.messages.length;
        result.importedParts += destinationRefs.reduce(
          (total, message) => total + message.parts.length,
          0,
        );
        destinationBySourceInstance.set(sourceInstanceKey, {
          sourceKind: record.sourceKind,
          sourceInstance: record.sourceInstance,
          sourceConversationId: record.sourceConversationId,
          sessionId,
        });
      }

      result.sessions = Array.from(destinationBySourceInstance.values());
      return result;
    });
  }

  async listTranscript(
    input: ListTranscriptInput,
  ): Promise<ListTranscriptResult> {
    const sessionResult = await this.client.query<TranscriptRow>(
      READ_TRANSCRIPT_SESSION_SQL,
      [input.sessionId, input.userId ?? null],
    );
    const sessionRow = sessionResult.rows[0];
    if (!sessionRow) {
      return { messages: [], nextCursor: null, snapshot: 0, supersededTurnIds: [], sessionFound: false };
    }
    const snapshot = input.snapshot ?? toNumber(sessionRow.last_sequence ?? 0);
    if (
      !Number.isSafeInteger(snapshot) ||
      snapshot < 0 ||
      snapshot > toNumber(sessionRow.last_sequence ?? 0) ||
      (input.cursor != null && (!Number.isSafeInteger(input.cursor) || input.cursor < 0 || input.cursor > snapshot))
    ) {
      throw new InvalidSnapshotError();
    }
    const supersededResult = await this.client.query<TranscriptRow>(
      LIST_SUPERSEDED_TURNS_SQL,
      [input.sessionId, snapshot],
    );
    const result = await this.client.query<TranscriptRow>(LIST_TRANSCRIPT_SQL, [
      input.sessionId,
      input.runId ?? null,
      input.cursor ?? 0,
      snapshot,
      input.limit ?? 100,
      input.userId ?? null,
    ]);
    const messages = groupMessages(result.rows);
    const lastMessage = messages[messages.length - 1];

    return {
      messages,
      nextCursor:
        messages.length >= (input.limit ?? 100) && lastMessage
          ? firstSequence(lastMessage)
          : null,
      snapshot,
      supersededTurnIds: supersededResult.rows
        .map((row) => row.turn_id)
        .filter((value): value is string => typeof value === "string"),
      sessionFound: true,
    };
  }

  async hasLegacyHistoryArtifactReference(input: {
    sessionId: string;
    userId: string;
    messageId: string;
    partId: string;
    toolCallId: string;
  }): Promise<boolean> {
    const result = await this.client.query<TranscriptRow>(
      HAS_LEGACY_HISTORY_ARTIFACT_REFERENCE_SQL,
      [input.userId, input.sessionId, input.messageId, input.partId, input.toolCallId],
    );
    return result.rows.length > 0;
  }

  async getCanonicalAssistantMessageId(input: {
    sessionId: string;
    userId: string;
    turnId: string;
    phase: "commentary" | "final_answer";
  }): Promise<string | null> {
    const result = await this.client.query<TranscriptRow>(READ_CANONICAL_ASSISTANT_ID_SQL, [
      input.sessionId,
      input.userId,
      input.turnId,
      input.phase,
    ]);
    const id = result.rows[0]?.message_id;
    return typeof id === "string" ? id : null;
  }

  async findSessionScope(userId: string, lookup: SessionScopeLookup): Promise<SessionScope | null> {
    const byId = "sessionId" in lookup;
    if (byId && !sessionIdSchema.safeParse(lookup.sessionId).success) return null;
    // Ownership checks need no sidebar status, title or lifecycle joins.
    const result = await this.client.query<SessionScope>(`
      SELECT s.id, s.user_id AS "userId", s.workspace_id AS "workspaceId", s.thread_id AS "threadId",
             s.task_id AS "taskId", s.repository, s.active_run_id AS "activeRunId"
      FROM sessions s JOIN tasks t ON t.id = s.task_id
      WHERE s.user_id = $1 AND t.user_id = $1
        AND ${byId ? "s.id" : "s.thread_id"} = $2
        ${byId && lookup.includeArchived ? "" : "AND s.archived_at IS NULL AND t.archived_at IS NULL"}
    `, [userId, byId ? lookup.sessionId : lookup.threadId]);
    return result.rows[0] ?? null;
  }

  async listSessions(userId: string, sessionId?: string): Promise<ListSessionsResult> {
    if (sessionId !== undefined && !sessionIdSchema.safeParse(sessionId).success) {
      return { tasks: [], sessions: [] };
    }
    const result = await this.client.query<TranscriptRow>(
      listSessionsSql(sessionId !== undefined),
      sessionId === undefined ? [userId] : [userId, sessionId],
    );

    return {
      tasks: mapUniqueTasks(result.rows),
      sessions: result.rows
        .filter((row) => row.session_id)
        .map((row) => mapSessionRow(row)),
    };
  }

  async listArchivedSessions(userId: string, sessionId?: string): Promise<SessionRecord[]> {
    if (sessionId !== undefined && !sessionIdSchema.safeParse(sessionId).success) return [];
    const result = await this.client.query<TranscriptRow>(
      listArchivedSessionsSql(sessionId !== undefined),
      sessionId === undefined ? [userId] : [userId, sessionId],
    );
    return result.rows.map((row) => mapSessionRow(row));
  }

  async transaction<T>(
    callback: (repository: TranscriptRepository) => Promise<T>,
  ): Promise<T> {
    return await this.client.transaction(async (tx) => {
      return await callback(
        new PostgresTranscriptRepository(tx, this.clock, true),
      );
    });
  }
}

function validateLegacyImport(input: LegacyHistoryImportInput): void {
  assertNonEmpty(input.sourceEnvironment, "sourceEnvironment");
  assertNonEmpty(input.sourceNamespace, "sourceNamespace");
  assertNonEmpty(input.sessionTitle, "sessionTitle");
  assertNonEmpty(input.userId, "userId");
  if (input.githubSubject !== "46601256") {
    throw new Error("Legacy history import is approved only for GitHub subject 46601256");
  }
  assertSha256(input.inventorySha256, "inventorySha256");
  if (!(input.inventoryCutoff instanceof Date) || !Number.isFinite(input.inventoryCutoff.getTime())) {
    throw new Error("inventoryCutoff must be a valid Date");
  }
  if (input.records.length === 0) {
    throw new Error("Legacy history import requires a non-empty frozen inventory");
  }
  const sourceIdentities = new Set<string>();
  for (const record of input.records) {
    assertNonEmpty(record.sourceInstance, "sourceInstance");
    if (record.sourceConversationId !== null) {
      assertNonEmpty(record.sourceConversationId, "sourceConversationId");
    }
    if (record.sourceKind === "durable_object_export") {
      if (!record.sourceDoId?.trim() || record.sourceInstance !== record.sourceDoId) {
        throw new Error("Durable Object exports require the actual DO ID as sourceDoId and sourceInstance");
      }
    } else if (record.sourceKind === "local_wrangler_sqlite") {
      if (record.sourceDoId !== null) {
        throw new Error("Local Wrangler SQLite records must leave the logical sourceDoId unknown");
      }
    } else {
      throw new Error("Unsupported legacy history source kind");
    }
    assertNonEmpty(record.sourceStorageKey, "sourceStorageKey");
    assertSha256(record.sourceSha256, "sourceSha256");
    if (!(record.sourceRaw instanceof Uint8Array)) {
      throw new Error("Legacy history sourceRaw must be original bytes");
    }
    if (record.sourceRaw.byteLength === 0) {
      throw new Error(`Legacy history source is empty: ${record.sourceStorageKey}`);
    }
    if (record.sourceCreatedAt !== null && !Number.isFinite(record.sourceCreatedAt.getTime())) {
      throw new Error(`Legacy history source timestamp is invalid: ${record.sourceStorageKey}`);
    }
    if (!record.messages.length) {
      throw new Error(`Legacy history record has no visible messages: ${record.sourceStorageKey}`);
    }
    const sourceIdentity = `${record.sourceKind}\u0000${record.sourceInstance}\u0000${record.sourceStorageKey}`;
    if (sourceIdentities.has(sourceIdentity)) {
      throw new Error(`Duplicate legacy source identity: ${record.sourceStorageKey}`);
    }
    sourceIdentities.add(sourceIdentity);
    for (const message of record.messages) {
      if (!isTranscriptRole(message.role) || !message.parts.length) {
        throw new Error(`Legacy message has an unsupported role or no inspectable parts: ${record.sourceStorageKey}`);
      }
      if (message.createdAt !== null && !Number.isFinite(message.createdAt.getTime())) {
        throw new Error(`Legacy message timestamp is invalid: ${record.sourceStorageKey}`);
      }
      for (const part of message.parts) {
        if (!isTranscriptPartType(part.type)) {
          throw new Error(`Legacy message has an unsupported part type: ${record.sourceStorageKey}`);
        }
      }
    }
  }
}

function legacySourceGroupKey(record: LegacyHistoryImportRecord): string {
  const sourceConversationIdentity = record.sourceKind === "durable_object_export"
    ? record.sourceDoId ?? record.sourceInstance
    : record.sourceConversationId ?? `unknown-row:${record.sourceStorageKey}`;
  return `${record.sourceKind}\u0000${record.sourceInstance}\u0000${sourceConversationIdentity}`;
}

async function assertLegacyGitHubOwner(
  client: SqlClient,
  githubSubject: string,
  userId: string,
): Promise<void> {
  const result = await client.query<TranscriptRow>(
    `SELECT accounts.user_id FROM accounts
      JOIN users ON users.id = accounts.user_id
      WHERE accounts.provider = 'github'
        AND accounts.provider_account_id = $1
      LIMIT 2`,
    [githubSubject],
  );
  if (result.rows.length !== 1 || result.rows[0]?.user_id !== userId) {
    throw new Error("GitHub subject 46601256 must resolve to exactly one selected target user");
  }
}

async function createLegacyRecoverySession(
  client: SqlClient,
  input: { sessionId: string; userId: string; title: string; now: Date },
): Promise<void> {
  await client.query(
    `INSERT INTO tasks (id, user_id, workspace_id, title, status, created_at, updated_at)
      VALUES ($1, $2, NULL, $3, 'active', $4, $4)`,
    [input.sessionId, input.userId, input.title, input.now],
  );
  await client.query(
    `INSERT INTO sessions (
        id, user_id, workspace_id, thread_id, thread_binding_source, task_id,
        title, title_source, title_status, repository, active_run_id, mode,
        status, last_sequence, created_at, updated_at
      ) VALUES ($1, $2, NULL, NULL, 'legacy_recovery', $1, $3,
        'preview', 'ready', NULL, NULL, 'build', 'idle', 0, $4, $4)`,
    [input.sessionId, input.userId, input.title, input.now],
  );
}

async function insertLegacyMessages(
  client: SqlClient,
  input: {
    sessionId: string;
    sourceInstance: string;
    sourceStorageKey: string;
    messages: LegacyHistoryImportMessage[];
    now: Date;
  },
): Promise<Array<{ sourceMessageId: string | null; messageId: string; parts: Array<{
  sourcePartId: string | null;
  sourceToolCallId: string | null;
  partId: string;
}> }>> {
  const refs: Array<{ sourceMessageId: string | null; messageId: string; parts: Array<{
    sourcePartId: string | null;
    sourceToolCallId: string | null;
    partId: string;
  }> }> = [];
  for (const [messageIndex, message] of input.messages.entries()) {
    const createdAt = message.createdAt ?? input.now;
    const dedupeKey = `legacy:${await hashBytes(
      new TextEncoder().encode(`${input.sourceInstance}\u0000${input.sourceStorageKey}\u0000${messageIndex}`),
    )}`;
    const inserted = await client.query<TranscriptRow>(
      `INSERT INTO messages (session_id, run_id, role, client_message_id, dedupe_key, created_at)
        VALUES ($1, NULL, $2, $3, $4, $5) RETURNING id AS message_id`,
      [input.sessionId, message.role, message.sourceMessageId, dedupeKey, createdAt],
    );
    const messageId = requireString(inserted.rows[0]?.message_id, "imported message id");
    const lastSequence = await incrementSessionSequence(
      client,
      input.sessionId,
      message.parts.length,
      input.now,
    );
    const first = lastSequence - message.parts.length + 1;
    const parts: Array<{ sourcePartId: string | null; sourceToolCallId: string | null; partId: string }> = [];
    for (const [partIndex, part] of message.parts.entries()) {
      const created = await client.query<TranscriptRow>(
        `INSERT INTO message_parts (
            session_id, message_id, run_id, part_type, session_sequence, content_json, created_at
          ) VALUES ($1, $2, NULL, $3, $4, $5::jsonb, $6) RETURNING id AS part_id`,
        [input.sessionId, messageId, part.type, first + partIndex, JSON.stringify(part.content), createdAt],
      );
      parts.push({
        sourcePartId: part.sourcePartId,
        sourceToolCallId: part.sourceToolCallId,
        partId: requireString(created.rows[0]?.part_id, "imported part id"),
      });
    }
    refs.push({ sourceMessageId: message.sourceMessageId, messageId, parts });
  }
  return refs;
}

function isTranscriptRole(value: string): value is TranscriptMessageRole {
  return value === "system" || value === "user" || value === "assistant" || value === "tool";
}

function isTranscriptPartType(value: string): value is TranscriptMessagePartType {
  return value === "text" || value === "tool_call" || value === "tool_result" ||
    value === "activity" || value === "compaction_summary" || value === "raw";
}

function assertNonEmpty(value: string, field: string): void {
  if (!value.trim()) throw new Error(`${field} must not be empty`);
}

function assertSha256(value: string, field: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${field} must be 64 lowercase hexadecimal characters`);
  }
}

async function hashBytes(value: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(value.byteLength);
  new Uint8Array(input).set(value);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesEqual(left: unknown, right: Uint8Array): boolean {
  if (!(left instanceof Uint8Array) || left.byteLength !== right.byteLength) return false;
  return left.every((value, index) => value === right[index]);
}

function readJsonRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try { value = JSON.parse(value) as unknown; } catch { return null; }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readLegacyDestinationRefs(value: unknown): LegacyDestinationRefs | null {
  const refs = readJsonRecord(value);
  if (
    !refs ||
    typeof refs.sourceProjectionSha256 !== "string" ||
    !(refs.sourceConversationId === null || typeof refs.sourceConversationId === "string") ||
    !Array.isArray(refs.messages)
  ) {
    return null;
  }
  const messages: LegacyDestinationMessageRef[] = [];
  for (const candidate of refs.messages) {
    const message = readJsonRecord(candidate);
    if (
      !message ||
      !(message.sourceMessageId === null || typeof message.sourceMessageId === "string") ||
      typeof message.messageId !== "string" ||
      !Array.isArray(message.parts)
    ) {
      return null;
    }
    const parts: LegacyDestinationPartRef[] = [];
    for (const partCandidate of message.parts) {
      const part = readJsonRecord(partCandidate);
      if (
        !part ||
        !(part.sourcePartId === null || typeof part.sourcePartId === "string") ||
        !(part.sourceToolCallId === null || typeof part.sourceToolCallId === "string") ||
        typeof part.partId !== "string"
      ) {
        return null;
      }
      parts.push({
        sourcePartId: part.sourcePartId,
        sourceToolCallId: part.sourceToolCallId,
        partId: part.partId,
      });
    }
    messages.push({
      sourceMessageId: message.sourceMessageId,
      messageId: message.messageId,
      parts,
    });
  }
  return {
    sourceProjectionSha256: refs.sourceProjectionSha256,
    sourceConversationId: refs.sourceConversationId,
    messages,
  };
}

async function assertLegacyDestinationMatches(
  client: SqlClient,
  input: {
    sessionId: string;
    userId: string;
    sourceInstance: string;
    sourceStorageKey: string;
    messages: LegacyHistoryImportMessage[];
    refs: LegacyDestinationRefs;
  },
): Promise<void> {
  const messageRefs = input.refs.messages;
  if (messageRefs.length !== input.messages.length) {
    throw legacyDestinationConflict(input.sourceStorageKey, "message reference count changed");
  }

  const messageIds = new Set<string>();
  const partIds = new Set<string>();
  for (const [messageIndex, message] of input.messages.entries()) {
    const ref = messageRefs[messageIndex];
    if (
      !ref ||
      ref.sourceMessageId !== message.sourceMessageId ||
      !ref.messageId ||
      messageIds.has(ref.messageId) ||
      ref.parts.length !== message.parts.length
    ) {
      throw legacyDestinationConflict(input.sourceStorageKey, "message references changed");
    }
    messageIds.add(ref.messageId);
    for (const [partIndex, part] of message.parts.entries()) {
      const partRef = ref.parts[partIndex];
      if (
        !partRef ||
        partRef.sourcePartId !== part.sourcePartId ||
        partRef.sourceToolCallId !== part.sourceToolCallId ||
        !partRef.partId ||
        partIds.has(partRef.partId)
      ) {
        throw legacyDestinationConflict(input.sourceStorageKey, "part references changed");
      }
      partIds.add(partRef.partId);
    }
  }

  const stored = await client.query<LegacyDestinationRow>(
    READ_LEGACY_DESTINATION_SQL,
    [Array.from(messageIds)],
  );
  const rowsByMessageId = new Map<string, LegacyDestinationRow[]>();
  for (const row of stored.rows) {
    const messageId = row.message_id;
    if (!messageId || !messageIds.has(messageId)) {
      throw legacyDestinationConflict(input.sourceStorageKey, "unexpected message reference");
    }
    rowsByMessageId.set(messageId, [
      ...(rowsByMessageId.get(messageId) ?? []),
      row,
    ]);
  }

  let previousSequence = -1;
  for (const [messageIndex, message] of input.messages.entries()) {
    const ref = messageRefs[messageIndex]!;
    const rows = rowsByMessageId.get(ref.messageId);
    if (!rows || rows.length !== message.parts.length) {
      throw legacyDestinationConflict(input.sourceStorageKey, "stored message or part count changed");
    }
    const firstRow = rows[0]!;
    const expectedDedupeKey = `legacy:${await hashBytes(
      new TextEncoder().encode(`${input.sourceInstance}\u0000${input.sourceStorageKey}\u0000${messageIndex}`),
    )}`;
    if (
      firstRow.message_session_id !== input.sessionId ||
      firstRow.message_role !== message.role ||
      firstRow.message_client_message_id !== message.sourceMessageId ||
      firstRow.message_dedupe_key !== expectedDedupeKey ||
      (message.createdAt !== null && !sameInstant(firstRow.message_created_at, message.createdAt))
    ) {
      throw legacyDestinationConflict(input.sourceStorageKey, "stored message identity changed");
    }

    for (const [partIndex, part] of message.parts.entries()) {
      const partRef = ref.parts[partIndex]!;
      const row = rows[partIndex]!;
      const sequence = toNumber(row.part_session_sequence);
      if (
        row.part_id !== partRef.partId ||
        row.part_message_id !== ref.messageId ||
        row.part_session_id !== input.sessionId ||
        row.part_type !== part.type ||
        canonicalJsonStringify(row.part_content_json) !== canonicalJsonStringify(part.content) ||
        sequence <= previousSequence ||
        (message.createdAt !== null && !sameInstant(row.part_created_at, message.createdAt))
      ) {
        throw legacyDestinationConflict(input.sourceStorageKey, "stored part identity or order changed");
      }
      previousSequence = sequence;
    }
  }
}

function legacyDestinationConflict(sourceStorageKey: string, reason: string): Error {
  return new Error(`Legacy history destination conflict for ${sourceStorageKey}: ${reason}`);
}

function canonicalJsonStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJsonStringify(item)}`).join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  return serialized ?? "undefined";
}

function sameInstant(value: string | Date | null | undefined, expected: Date): boolean {
  const actual = value instanceof Date ? value : value ? new Date(value) : null;
  return Boolean(actual && Number.isFinite(actual.getTime()) && actual.getTime() === expected.getTime());
}

const FIND_LEGACY_RECEIPT_SQL = `
  SELECT source_kind, source_do_id, source_instance, inventory_sha256, inventory_cutoff,
    source_sha256, github_subject,
    user_id::text AS user_id, session_id::text AS session_id,
    destination_refs, source_raw
  FROM legacy_history_import_receipts
  WHERE source_environment = $1 AND source_namespace = $2 AND source_kind = $3
    AND source_instance = $4 AND source_storage_key = $5
`;

const READ_LEGACY_DESTINATION_SQL = `
  SELECT
    m.id::text AS message_id,
    m.session_id::text AS message_session_id,
    m.role AS message_role,
    m.client_message_id AS message_client_message_id,
    m.dedupe_key AS message_dedupe_key,
    m.created_at AS message_created_at,
    p.id::text AS part_id,
    p.session_id::text AS part_session_id,
    p.message_id::text AS part_message_id,
    p.part_type AS part_type,
    p.session_sequence AS part_session_sequence,
    p.content_json AS part_content_json,
    p.created_at AS part_created_at
  FROM messages m
  JOIN message_parts p ON p.message_id = m.id
  WHERE m.id::text = ANY($1::text[])
  ORDER BY p.session_sequence ASC, p.id ASC
  FOR SHARE OF m, p
`;

const INSERT_LEGACY_RECEIPT_SQL = `
  INSERT INTO legacy_history_import_receipts (
    source_environment, source_namespace, source_do_id, source_kind,
    source_instance, source_storage_key,
    inventory_sha256, inventory_cutoff, source_sha256, github_subject,
    user_id, session_id, destination_refs, source_created_at, source_raw
  ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
`;

async function deleteArchivedSessionWithClient(
  client: SqlClient,
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const target = await lockOwnedArchivedSession(client, userId, sessionId);
  if (!target) return false;
  const deleted = await client.query<TranscriptRow>(
    DELETE_ARCHIVED_SESSION_SQL,
    [userId, sessionId, target.task_id],
  );
  const taskId = deleted.rows[0]?.task_id;
  if (!taskId) {
    return false;
  }
  await client.query(DELETE_ORPHANED_TASK_SQL, [userId, taskId]);
  return true;
}

async function ensureSessionWithClient(
  client: SqlClient,
  input: EnsureTranscriptSessionInput,
  now: Date,
): Promise<SessionRecord> {
  const writer = input.writer === undefined ? undefined : validateWriter(input);
  if (writer) {
    // Serialize sibling creation before reading the count in a new statement.
    const parent = await client.query(`
      SELECT s.id FROM sessions s
      JOIN tasks t ON t.id = s.task_id AND t.user_id = s.user_id AND t.workspace_id = s.workspace_id
      JOIN workspaces w ON w.id = s.workspace_id AND w.user_id = s.user_id
      JOIN repos r ON r.id = w.repo_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.workspace_id = $3
        AND s.repository = $4 AND lower(r.full_name) = lower($4)
        AND s.archived_at IS NULL AND t.archived_at IS NULL AND t.status = 'active'
        AND w.status = 'active'
        AND NOT EXISTS (SELECT FROM session_writers WHERE session_id = s.id)
      FOR UPDATE OF s, t FOR SHARE OF w, r`,
      [writer.parentSessionId, input.userId, input.workspaceId!, input.repository!]);
    if (!parent.rows.length) throw new SessionWriterConflictError();
    const existing = await client.query<TranscriptRow>(`
      SELECT ${SESSION_COLUMNS} FROM sessions
      WHERE id = $1 AND user_id = $2
        AND EXISTS (SELECT FROM tasks t WHERE t.id = sessions.task_id
          AND t.user_id = $2 AND t.workspace_id = sessions.workspace_id
          AND t.archived_at IS NULL AND t.status = 'active')
      FOR UPDATE`, [input.sessionId, input.userId]);
    if (existing.rows[0]) {
      const saved = mapSessionRow(existing.rows[0]);
      assertWriterRetry(input, writer, saved);
      return saved;
    }
    const count = await client.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM session_writers WHERE parent_session_id = $1",
      [writer.parentSessionId],
    );
    if (count.rows[0]!.total >= MAX_SESSION_WRITERS) throw new SessionWriterConflictError();
  }
  const task = await upsertTask(client, input, now);
  const workspaceProvided = input.workspaceId !== undefined;
  const threadIdProvided = input.threadId !== undefined;
  const taskIdProvided = input.taskId !== undefined && input.taskId !== null;
  const repositoryProvided = input.repository !== undefined;
  const activeRunIdProvided = input.activeRunId !== undefined;
  const titleSource = input.titleSource ?? "preview";
  const result = await client.query<TranscriptRow>(UPSERT_SESSION_SQL, [
    input.sessionId,
    input.userId,
    input.workspaceId ?? null,
    input.threadId ?? null,
    task.id,
    input.title ?? task.title,
    input.repository ?? null,
    input.activeRunId ?? null,
    input.mode ?? null,
    input.status ?? "idle",
    titleSource,
    now,
    workspaceProvided,
    threadIdProvided,
    taskIdProvided,
    repositoryProvided,
    activeRunIdProvided,
    !!writer,
    input.dispatch ? JSON.stringify(input.dispatch) : null,
  ]);

  if (!result.rows[0]) throw new SessionWriterConflictError();
  const session = mapSessionRow(result.rows[0]);
  if (!writer) return session;
  await client.query(`
    INSERT INTO session_writers (session_id, parent_session_id, target, label)
    VALUES ($1, $2, $3::jsonb, $4)`,
    [session.id, writer.parentSessionId, JSON.stringify(writer.target), writer.label]);
  return { ...session, writer };
}

async function upsertTask(
  client: SqlClient,
  input: EnsureTranscriptSessionInput,
  now: Date,
): Promise<TaskRecord> {
  const workspaceProvided = input.workspaceId !== undefined;
  const titleProvided = input.title !== undefined && input.title !== null;
  const result = await client.query<TranscriptRow>(UPSERT_TASK_SQL, [
    input.taskId ?? input.sessionId,
    input.userId,
    input.workspaceId ?? null,
    input.title ?? "Untitled task",
    now,
    workspaceProvided,
    titleProvided,
    input.writer !== undefined,
  ]);
  if (!result.rows[0]) throw new SessionWriterConflictError();

  return mapTaskRow(readReturnedRow(result.rows[0], "tasks"));
}

async function updateSessionWithClient(
  client: SqlClient,
  statement: string,
  params: readonly SqlValue[],
): Promise<SessionRecord | null> {
  const result = await client.query<TranscriptRow>(statement, params);
  const row = result.rows[0];
  return row ? mapSessionRow(row) : null;
}

async function assertSessionExists(
  client: SqlClient,
  sessionId: string,
): Promise<void> {
  const result = await client.query<TranscriptRow>(FIND_SESSION_SQL, [
    sessionId,
  ]);
  if (!result.rows[0]) {
    throw new Error(`Transcript session not found: ${sessionId}`);
  }
}

async function appendMessageWithClient(
  client: SqlClient,
  input: AppendExistingTranscriptMessageInput,
  now: Date,
): Promise<TranscriptMessageRecord> {
  assertHasParts(input.parts);
  const inserted = await insertMessage(client, input, now);
  if (!inserted) {
    return await readMessageByDedupeKey(
      client,
      input.sessionId,
      input.dedupeKey,
    );
  }

  const lastSequence = await incrementSessionSequence(
    client,
    input.sessionId,
    input.parts.length,
    now,
  );
  const startSequence = lastSequence - input.parts.length + 1;
  const parts = await insertMessageParts(
    client,
    input,
    inserted.id,
    startSequence,
    now,
  );

  return { ...inserted, parts };
}

async function insertMessage(
  client: SqlClient,
  input: AppendExistingTranscriptMessageInput,
  now: Date,
): Promise<TranscriptMessageRecord | null> {
  const result = await client.query<TranscriptRow>(INSERT_MESSAGE_SQL, [
    input.sessionId,
    input.runId ?? null,
    input.role,
    input.clientMessageId ?? null,
    input.dedupeKey,
    now,
  ]);
  const row = result.rows[0];
  return row ? { ...mapMessageRow(row), parts: [] } : null;
}

async function readMessageByDedupeKey(
  client: SqlClient,
  sessionId: string,
  dedupeKey: string,
): Promise<TranscriptMessageRecord> {
  const result = await client.query<TranscriptRow>(FIND_MESSAGE_BY_DEDUPE_SQL, [
    sessionId,
    dedupeKey,
  ]);
  const messages = groupMessages(result.rows);
  const message = messages[0];
  if (!message) {
    throw new Error(
      `Transcript message not found for dedupe key: ${dedupeKey}`,
    );
  }
  return message;
}

async function incrementSessionSequence(
  client: SqlClient,
  sessionId: string,
  increment: number,
  now: Date,
): Promise<number> {
  const result = await client.query<TranscriptRow>(
    INCREMENT_SESSION_SEQUENCE_SQL,
    [sessionId, increment, now],
  );
  return toNumber(readReturnedRow(result.rows[0], "sessions").last_sequence);
}

async function insertMessageParts(
  client: SqlClient,
  input: AppendExistingTranscriptMessageInput,
  messageId: string,
  startSequence: number,
  now: Date,
): Promise<TranscriptMessagePartRecord[]> {
  const values: SqlValue[] = [];
  const placeholders: string[] = [];
  let paramIdx = 1;

  for (let i = 0; i < input.parts.length; i++) {
    const part = input.parts[i]!;
    const sequence = startSequence + i;
    values.push(
      input.sessionId,
      messageId,
      input.runId ?? null,
      part.type,
      sequence,
      JSON.stringify(part.content),
      now,
    );
    placeholders.push(
      `($${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::jsonb, $${paramIdx++})`,
    );
  }

  const sql = `
    INSERT INTO message_parts (
      session_id,
      message_id,
      run_id,
      part_type,
      session_sequence,
      content_json,
      created_at
    )
    VALUES ${placeholders.join(", ")}
    RETURNING
      id AS part_id,
      session_id,
      message_id,
      run_id,
      part_type,
      session_sequence,
      content_json::text AS content_json,
      created_at AS part_created_at
  `;

  const result = await client.query<TranscriptRow>(sql, values);
  return result.rows.map((row) => mapMessagePartRow(row));
}

function mapUniqueTasks(rows: TranscriptRow[]): TaskRecord[] {
  const tasks = new Map<string, TaskRecord>();
  for (const row of rows) {
    const task = mapTaskRow(row);
    tasks.set(task.id, task);
  }
  return Array.from(tasks.values());
}

function groupMessages(rows: TranscriptRow[]): TranscriptMessageRecord[] {
  const messages = new Map<string, TranscriptMessageRecord>();
  for (const row of rows) {
    const messageId = requireString(row.message_id, "message_id");
    const existing = messages.get(messageId) ?? {
      ...mapMessageRow(row),
      parts: [],
    };
    existing.parts.push(mapMessagePartRow(row));
    messages.set(messageId, existing);
  }
  return Array.from(messages.values()).sort(
    (left, right) => firstSequence(left) - firstSequence(right),
  );
}

function mapTaskRow(row: TranscriptRow): TaskRecord {
  return {
    id: requireString(row.task_id, "task_id"),
    userId: requireString(row.task_user_id, "task_user_id"),
    workspaceId: row.task_workspace_id ?? null,
    title: requireString(row.task_title, "task_title"),
    status: mapTaskStatus(requireString(row.task_status, "task_status")),
    createdAt: toIsoString(row.task_created_at),
    updatedAt: toIsoString(row.task_updated_at),
    archivedAt: row.task_archived_at ? toIsoString(row.task_archived_at) : null,
  };
}

function mapSessionRow(row: TranscriptRow): SessionRecord {
  return {
    ...(row.cloud_dispatch ? { dispatch: CloudDispatchSchema.parse(row.cloud_dispatch) } : {}),
    id: requireString(row.session_id, "session_id"),
    userId: requireString(row.session_user_id, "session_user_id"),
    workspaceId: row.session_workspace_id ?? null,
    threadId: row.session_thread_id ?? null,
    taskId: requireString(row.session_task_id, "session_task_id"),
    ...(row.writer != null ? { writer: HostedWriterSchema.parse(row.writer) } : {}),
    title: requireString(row.session_title, "session_title"),
    titleSource: mapChatTitleSource(
      requireString(row.title_source, "title_source"),
    ),
    repository: row.repository ?? null,
    activeRunId: row.active_run_id ?? null,
    ...(row.activity_harness ? { activityContext: ActivityContextSchema.parse({ harness: row.activity_harness }) } : {}),
    ...(row.latest_run_id !== undefined
      ? { latestRunId: row.latest_run_id }
      : {}),
    titleVersion: toNumber(row.title_version ?? 1),
    titleStatus: row.title_status ?? "ready",
    mode: requireString(row.mode, "mode"),
    status: mapSessionStatus(
      requireString(row.session_status, "session_status"),
    ),
    ...(row.waiting_for_input_turn_id
      ? { waitingForInputTurnId: TurnIdSchema.parse(row.waiting_for_input_turn_id) }
      : {}),
    pinnedAt: row.pinned_at ? toIsoString(row.pinned_at) : null,
    archivedAt: row.archived_at ? toIsoString(row.archived_at) : null,
    createdAt: toIsoString(row.session_created_at),
    updatedAt: toIsoString(row.session_updated_at),
  };
}

function mapMessageRow(
  row: TranscriptRow,
): Omit<TranscriptMessageRecord, "parts"> {
  return {
    id: requireString(row.message_id, "message_id"),
    sessionId: requireString(row.session_id, "session_id"),
    runId: row.run_id ?? null,
    role: mapMessageRole(requireString(row.role, "role")),
    clientMessageId: row.client_message_id ?? null,
    createdAt: toIsoString(row.message_created_at),
  };
}

function mapMessagePartRow(row: TranscriptRow): TranscriptMessagePartRecord {
  let content = parseContentJson(row.content_json, row.part_id);
  if (
    row.role === "user" &&
    row.admission_turn_id &&
    row.admission_thread_id &&
    row.admission_run_attempt_id
  ) {
    const original = isJsonRecord(content) ? content : { value: content };
    const originalMetadata = isJsonRecord(original.metadata) ? original.metadata : {};
    const originalIdentity = isJsonRecord(originalMetadata.canonicalIdentity)
      ? originalMetadata.canonicalIdentity
      : {};
    content = {
      ...original,
      metadata: {
        ...originalMetadata,
        canonicalIdentity: {
          ...originalIdentity,
          threadId: row.admission_thread_id,
          turnId: row.admission_turn_id,
          runAttemptId: row.admission_run_attempt_id,
          ...(row.admission_revision_of_turn_id
            ? { revisionOfTurnId: row.admission_revision_of_turn_id }
            : {}),
        },
      },
    } as JsonValue;
  } else if (
    row.role === "assistant" &&
    row.canonical_turn_id &&
    row.canonical_run_attempt_id &&
    row.canonical_item_id &&
    row.canonical_phase
  ) {
    const original = isJsonRecord(content) ? content : { value: content };
    const originalMetadata = isJsonRecord(original.metadata) ? original.metadata : {};
    const originalIdentity = isJsonRecord(originalMetadata.canonicalIdentity)
      ? originalMetadata.canonicalIdentity
      : {};
    content = {
      ...original,
      metadata: {
        ...originalMetadata,
        canonicalIdentity: {
          ...originalIdentity,
          ...(row.admission_thread_id ? { threadId: row.admission_thread_id } : {}),
          turnId: row.canonical_turn_id,
          runAttemptId: row.canonical_run_attempt_id,
          ...(row.admission_revision_of_turn_id
            ? { revisionOfTurnId: row.admission_revision_of_turn_id }
            : {}),
        },
        itemId: row.canonical_item_id,
        phase: row.canonical_phase,
      },
    } as JsonValue;
  }
  return {
    id: requireString(row.part_id, "part_id"),
    messageId: requireString(row.message_id, "message_id"),
    sessionId: requireString(row.session_id, "session_id"),
    runId: row.run_id ?? null,
    type: mapPartType(requireString(row.part_type, "part_type")),
    sessionSequence: toNumber(row.session_sequence),
    content,
    createdAt: toIsoString(row.part_created_at),
  };
}

function isJsonRecord(value: unknown): value is Record<string, JsonValue> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mapTaskStatus(status: string): TaskRecord["status"] {
  if (status === "active" || status === "archived") {
    return status;
  }
  throw new Error(`Unsupported task status: ${status}`);
}

function mapSessionStatus(status: string): SessionRecord["status"] {
  if (
    status === "idle" ||
    status === "running" ||
    status === "waiting_for_approval" ||
    status === "completed" ||
    status === "paused" ||
    status === "failed"
  ) {
    return status;
  }
  throw new Error(`Unsupported session status: ${status}`);
}

function mapChatTitleSource(titleSource: string): ChatTitleSource {
  if (
    titleSource === "preview" ||
    titleSource === "generated" ||
    titleSource === "user"
  ) {
    return titleSource;
  }
  throw new Error(`Unsupported chat title source: ${titleSource}`);
}

function mapMessageRole(role: string): TranscriptMessageRole {
  if (
    role === "system" ||
    role === "user" ||
    role === "assistant" ||
    role === "tool"
  ) {
    return role;
  }
  throw new Error(`Unsupported transcript message role: ${role}`);
}

function mapPartType(type: string): TranscriptMessagePartType {
  if (
    type === "text" ||
    type === "tool_call" ||
    type === "tool_result" ||
    type === "activity" ||
    type === "compaction_summary" ||
    type === "raw"
  ) {
    return type;
  }
  throw new Error(`Unsupported transcript message part type: ${type}`);
}

function parseContentJson(
  value: string | undefined,
  partId: unknown,
): JsonValue {
  if (value === undefined) {
    throw new Error(`Missing content_json for message_part ${String(partId)}`);
  }

  try {
    return JSON.parse(value) as JsonValue;
  } catch (error) {
    throw new Error(`Invalid content_json for message_part ${String(partId)}`, {
      cause: error,
    });
  }
}

function readReturnedRow(
  row: TranscriptRow | undefined,
  tableName: string,
): TranscriptRow {
  if (!row) {
    throw new Error(`${tableName} statement returned no row`);
  }
  return row;
}

function requireString(value: unknown, columnName: string): string {
  if (typeof value === "string") {
    return value;
  }
  throw new Error(`Expected ${columnName} to be a string`);
}

function toIsoString(value: string | Date | undefined): string {
  if (!value) {
    throw new Error("Missing timestamp column");
  }
  return value instanceof Date ? value.toISOString() : value;
}

function toNumber(value: number | string | undefined): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    return Number(value);
  }
  throw new Error("Missing numeric column");
}

const TASK_COLUMNS = `
  id AS task_id,
  user_id AS task_user_id,
  workspace_id AS task_workspace_id,
  title AS task_title,
  status AS task_status,
  created_at AS task_created_at,
  updated_at AS task_updated_at,
  archived_at AS task_archived_at
`;

const JOINED_TASK_COLUMNS = `
  tasks.id AS task_id,
  tasks.user_id AS task_user_id,
  tasks.workspace_id AS task_workspace_id,
  tasks.title AS task_title,
  tasks.status AS task_status,
  tasks.created_at AS task_created_at,
  tasks.updated_at AS task_updated_at,
  tasks.archived_at AS task_archived_at
`;

function writerColumn(session: "sessions" | "s"): string {
  return `(SELECT jsonb_build_object('parentSessionId', link.parent_session_id,
    'target', link.target, 'label', link.label)
    FROM session_writers link WHERE link.session_id = ${session}.id) AS writer`;
}

const SESSION_COLUMNS = `
  ${writerColumn("sessions")},
  cloud_dispatch,
  id AS session_id,
  user_id AS session_user_id,
  workspace_id AS session_workspace_id,
  thread_id AS session_thread_id,
  task_id AS session_task_id,
  title AS session_title,
  title_source,
  title_version,
  title_status,
  repository,
  active_run_id,
  mode,
  status AS session_status,
  pinned_at,
  archived_at,
  created_at AS session_created_at,
  updated_at AS session_updated_at
`;

const MESSAGE_COLUMNS = `
  m.id AS message_id,
  m.session_id,
  m.run_id,
  m.role,
  m.client_message_id,
  m.created_at AS message_created_at
`;

const PART_COLUMNS = `
  p.id AS part_id,
  p.part_type,
  p.session_sequence,
  p.content_json::text AS content_json,
  p.created_at AS part_created_at
`;

const UPSERT_TASK_SQL = `
  INSERT INTO tasks (id, user_id, workspace_id, title, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $5)
  ON CONFLICT (id)
  DO UPDATE SET
    workspace_id = CASE
      WHEN $6::boolean THEN EXCLUDED.workspace_id
      ELSE tasks.workspace_id
    END,
    title = CASE
      WHEN $7::boolean THEN EXCLUDED.title
      ELSE tasks.title
    END,
    updated_at = EXCLUDED.updated_at
  WHERE tasks.user_id = EXCLUDED.user_id AND NOT $8::boolean
    AND (NOT $6 OR tasks.workspace_id IS NOT DISTINCT FROM EXCLUDED.workspace_id
      OR NOT EXISTS (
        SELECT FROM sessions s JOIN session_writers link
          ON link.session_id = s.id OR link.parent_session_id = s.id
        WHERE s.task_id = tasks.id
      ))
  RETURNING ${TASK_COLUMNS}
`;

const UPSERT_SESSION_SQL = `
  INSERT INTO sessions (
    id,
    user_id,
    workspace_id,
    thread_id,
    task_id,
    title,
    title_source,
    title_version,
    repository,
    active_run_id,
    mode,
    status,
    created_at,
    updated_at,
    cloud_dispatch
  )
  VALUES ($1, $2, $3, $4, $5, $6, $11, 1, $7, $8, COALESCE($9::text, 'build'), $10, $12, $12, $19::jsonb)
  ON CONFLICT (id)
  DO UPDATE SET
    workspace_id = CASE
      WHEN $13::boolean THEN EXCLUDED.workspace_id
      ELSE sessions.workspace_id
    END,
    thread_id = CASE
      WHEN $14::boolean THEN EXCLUDED.thread_id
      ELSE sessions.thread_id
    END,
    task_id = CASE
      WHEN $15::boolean THEN EXCLUDED.task_id
      ELSE sessions.task_id
    END,
    repository = CASE
      WHEN $16::boolean THEN EXCLUDED.repository
      ELSE sessions.repository
    END,
    active_run_id = CASE
      WHEN EXCLUDED.cloud_dispatch IS NOT NULL AND sessions.active_run_id IS NOT NULL THEN sessions.active_run_id
      WHEN $17::boolean THEN EXCLUDED.active_run_id
      ELSE sessions.active_run_id
    END,
    mode = CASE WHEN EXCLUDED.cloud_dispatch IS NULL THEN COALESCE($9::text, sessions.mode) ELSE sessions.mode END,
    status = CASE WHEN EXCLUDED.cloud_dispatch IS NULL THEN EXCLUDED.status ELSE sessions.status END,
    updated_at = EXCLUDED.updated_at
  WHERE sessions.user_id = EXCLUDED.user_id AND NOT $18::boolean
    AND (
      ((NOT $13 OR sessions.workspace_id IS NOT DISTINCT FROM EXCLUDED.workspace_id)
        AND (NOT $14 OR sessions.thread_id IS NULL OR sessions.thread_id = EXCLUDED.thread_id)
        AND (NOT $15 OR sessions.task_id = EXCLUDED.task_id)
        AND (NOT $16 OR sessions.repository IS NOT DISTINCT FROM EXCLUDED.repository))
      OR NOT EXISTS (SELECT FROM session_writers link
        WHERE link.session_id = sessions.id OR link.parent_session_id = sessions.id)
    )
    AND (EXCLUDED.cloud_dispatch IS NULL OR sessions.cloud_dispatch = EXCLUDED.cloud_dispatch)
  RETURNING ${SESSION_COLUMNS}
`;

const FIND_SESSION_SQL = `
  SELECT ${SESSION_COLUMNS}
  FROM sessions
  WHERE id = $1
`;

const UPDATE_GENERATED_SESSION_TITLE_SQL = `
  UPDATE sessions
  SET title = $3,
      title_source = $4,
      title_status = $8,
      title_version = title_version + 1,
      updated_at = $5
  WHERE user_id = $1
    AND id = $2
    AND title_source IN ('preview', 'generated')
    AND archived_at IS NULL
    AND ($6::integer IS NULL OR title_version = $6)
    AND ($7::boolean = FALSE OR title_version = 1)
  RETURNING ${SESSION_COLUMNS}
`;

const UPDATE_SESSION_STATUS_SQL = `
  UPDATE sessions
  SET status = $3,
      updated_at = $4
  WHERE user_id = $1
    AND id = $2
    AND archived_at IS NULL
  RETURNING ${SESSION_COLUMNS}
`;

const RENAME_SESSION_TITLE_SQL = `
  UPDATE sessions
  SET title = $3,
      title_source = 'user',
      title_status = 'ready',
      title_version = title_version + 1,
      updated_at = $4
  WHERE user_id = $1
    AND id = $2
  RETURNING ${SESSION_COLUMNS}
`;

const PIN_SESSION_SQL = `
  UPDATE sessions
  SET pinned_at = $3,
      updated_at = $3
  WHERE user_id = $1
    AND id = $2
    AND archived_at IS NULL
    AND EXISTS (SELECT 1 FROM tasks WHERE tasks.id = sessions.task_id
      AND tasks.user_id = $1 AND tasks.archived_at IS NULL)
  RETURNING ${SESSION_COLUMNS}
`;

const UNPIN_SESSION_SQL = `
  UPDATE sessions
  SET pinned_at = NULL,
      updated_at = $3
  WHERE user_id = $1
    AND id = $2
  RETURNING ${SESSION_COLUMNS}
`;

const ARCHIVE_SESSION_SQL = `
  UPDATE sessions
  SET archived_at = $3,
      pinned_at = NULL,
      updated_at = $3
  WHERE user_id = $1
    AND id = $2
    AND archived_at IS NULL
    AND EXISTS (SELECT 1 FROM tasks WHERE tasks.id = sessions.task_id
      AND tasks.user_id = $1 AND tasks.archived_at IS NULL)
  RETURNING ${SESSION_COLUMNS}
`;

const UNARCHIVE_SESSION_SQL = `
  UPDATE sessions
  SET archived_at = NULL,
      updated_at = $3
  WHERE user_id = $1
    AND id = $2
  RETURNING ${SESSION_COLUMNS}
`;

const DELETE_ARCHIVED_SESSION_SQL = `
  DELETE FROM sessions
  WHERE user_id = $1
    AND id = $2
    AND task_id = $3
  RETURNING task_id
`;

const DELETE_ORPHANED_TASK_SQL = `
  DELETE FROM tasks
  WHERE user_id = $1
    AND id = $2
    AND NOT EXISTS (
      SELECT 1 FROM sessions WHERE sessions.task_id = tasks.id
    )
`;

const INSERT_MESSAGE_SQL = `
  INSERT INTO messages (
    session_id,
    run_id,
    role,
    client_message_id,
    dedupe_key,
    created_at
  )
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (session_id, dedupe_key) DO NOTHING
  RETURNING
    id AS message_id,
    session_id,
    run_id,
    role,
    client_message_id,
    created_at AS message_created_at
`;

const FIND_MESSAGE_BY_DEDUPE_SQL = `
  SELECT ${MESSAGE_COLUMNS}, ${PART_COLUMNS}
  FROM messages m
  JOIN message_parts p ON p.message_id = m.id
  WHERE m.session_id = $1 AND m.dedupe_key = $2
  ORDER BY p.session_sequence ASC
`;

const INCREMENT_SESSION_SEQUENCE_SQL = `
  UPDATE sessions
  SET last_sequence = last_sequence + $2,
      updated_at = $3
  WHERE id = $1
  RETURNING last_sequence
`;

const LIST_TRANSCRIPT_SQL = `
  SELECT ${MESSAGE_COLUMNS}, ${PART_COLUMNS},
    admission.turn_id AS admission_turn_id,
    admission.thread_id AS admission_thread_id,
    admission.run_attempt_id AS admission_run_attempt_id,
    admission.revision_of_turn_id AS admission_revision_of_turn_id,
    m.canonical_turn_id,
    m.canonical_run_attempt_id,
    m.canonical_item_id,
    m.canonical_phase
  FROM messages m
  JOIN message_parts p ON p.message_id = m.id
  JOIN sessions s ON s.id = p.session_id
  LEFT JOIN canonical_turn_admissions admission
    ON (
      (
        m.role = 'user'
        AND admission.session_id = m.session_id
        AND admission.client_message_id = m.client_message_id
      )
      OR (
        m.role = 'assistant'
        AND admission.turn_id = m.canonical_turn_id
        AND admission.run_attempt_id = m.canonical_run_attempt_id
      )
    )
    AND admission.admission_state = 'admitted'
  WHERE m.id IN (
    SELECT m2.id
    FROM messages m2
    JOIN message_parts p2 ON p2.message_id = m2.id
    JOIN sessions s2 ON s2.id = p2.session_id
    WHERE p2.session_id = $1
      AND ($2::text IS NULL OR p2.run_id = $2 OR m2.run_id = $2)
      AND p2.session_sequence <= $4
      AND ($6::uuid IS NULL OR s2.user_id = $6)
    GROUP BY m2.id
    HAVING MIN(p2.session_sequence) > $3
      -- A provisional first chunk is persisted as commentary. Keep the event
      -- history intact, but exclude withdrawn previews before paging messages.
      AND CASE WHEN m2.canonical_phase = 'commentary' THEN NOT EXISTS (
        SELECT 1 FROM canonical_lifecycle_events e
        WHERE e.turn_id = m2.canonical_turn_id
          AND e.run_attempt_id = m2.canonical_run_attempt_id
          AND e.event_type = 'item.completed'
          AND e.event_json ->> 'itemId' = m2.canonical_item_id
          AND e.event_json #>> '{producer,kind}' = 'runtime_kernel'
          AND e.event_json #> '{payload,result,previewReplaced}' = 'true'::jsonb
      ) ELSE TRUE END
    ORDER BY MIN(p2.session_sequence) ASC, m2.id ASC
    LIMIT $5
  )
    AND p.session_id = $1
    AND ($2::text IS NULL OR p.run_id = $2 OR m.run_id = $2)
    AND p.session_sequence <= $4
    AND ($6::uuid IS NULL OR s.user_id = $6)
  ORDER BY p.session_sequence ASC, p.id ASC
`;

const READ_TRANSCRIPT_SESSION_SQL = `
  SELECT last_sequence
  FROM sessions
  WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2)
`;

const READ_CANONICAL_ASSISTANT_ID_SQL = `
  SELECT m.id AS message_id
  FROM messages m
  JOIN sessions s ON s.id = m.session_id
  WHERE m.session_id = $1
    AND s.user_id = $2
    AND m.canonical_turn_id = $3
    AND m.canonical_phase = $4
  ORDER BY (
    SELECT MIN(p.session_sequence)
    FROM message_parts p
    WHERE p.message_id = m.id AND p.session_id = m.session_id
  ) ASC
  LIMIT 1
`;

const LIST_SUPERSEDED_TURNS_SQL = `
  SELECT DISTINCT branch.turn_id
  FROM (
    SELECT content_json #>> '{metadata,canonicalIdentity,revisionOfTurnId}' AS turn_id
    FROM message_parts
    WHERE session_id = $1
      AND session_sequence <= $2
      AND content_json #>> '{metadata,canonicalIdentity,revisionOfTurnId}' IS NOT NULL
    UNION
    SELECT admission.revision_of_turn_id AS turn_id
    FROM canonical_turn_admissions admission
    JOIN messages prompt
      ON prompt.session_id = admission.session_id
      AND prompt.client_message_id = admission.client_message_id
      AND prompt.role = 'user'
    JOIN message_parts prompt_part
      ON prompt_part.session_id = prompt.session_id
      AND prompt_part.message_id = prompt.id
    WHERE admission.session_id = $1
      AND admission.admission_state = 'admitted'
      AND admission.revision_of_turn_id IS NOT NULL
      AND prompt_part.session_sequence <= $2
  ) branch
  WHERE branch.turn_id IS NOT NULL
`;

// Non-UUID external IDs could never match a session returned by a list read.
const sessionIdSchema = z.string().uuid();

const listSessionsSql = (byId: boolean) => `
  SELECT
    ${JOINED_TASK_COLUMNS},
    s.id AS session_id,
    s.user_id AS session_user_id,
    s.workspace_id AS session_workspace_id,
    s.thread_id AS session_thread_id,
    ${writerColumn("s")},
    s.task_id AS session_task_id,
    s.title AS session_title,
    s.title_source,
    s.cloud_dispatch,
    s.title_version,
    s.title_status,
    s.repository,
    s.active_run_id,
    latest_admission.run_id AS latest_run_id,
    latest_admission.activity_harness,
    s.mode,
    CASE
      -- Preserve the admitted run for replay and Stop. Its lost owner cannot
      -- service a pending approval or input, even if a blocking event remains.
      WHEN s.status = 'running'
        AND latest_admission.run_id = s.active_run_id
        AND latest_admission.execution_state = 'recovery_required'
      THEN 'failed'
      WHEN s.status = 'running'
        AND current_turn_event.event_type = 'turn.blocking_changed'
        AND current_turn_event.event_json #>> '{payload,blockingState,kind}' = 'waiting_for_approval'
      THEN 'waiting_for_approval'
      ELSE s.status
    END AS session_status,
    CASE WHEN s.status = 'running'
      AND latest_admission.execution_state IS DISTINCT FROM 'recovery_required'
      AND current_turn_event.event_type = 'turn.blocking_changed'
      AND current_turn_event.event_json #>> '{payload,blockingState,kind}' = 'waiting_for_user_input'
      THEN current_turn.turn_id
    END AS waiting_for_input_turn_id,
    s.pinned_at,
    s.archived_at,
    s.created_at AS session_created_at,
    s.updated_at AS session_updated_at
  FROM tasks
  LEFT JOIN sessions s ON s.task_id = tasks.id AND s.archived_at IS NULL
  LEFT JOIN LATERAL (
    SELECT admission.run_id, admission.execution_state,
      COALESCE(admission.harness_admission_receipt_json #>> '{capture,selection,harness}', 'native') AS activity_harness
    FROM canonical_turn_admissions admission
    WHERE admission.session_id = s.id
      AND admission.turn_id = s.current_turn_id
      AND admission.thread_id = s.thread_id
      AND admission.workspace_id IS NOT DISTINCT FROM s.workspace_id::text
      AND admission.admission_state = 'admitted'
    LIMIT 1
  ) latest_admission ON TRUE
  LEFT JOIN LATERAL (
    SELECT started.turn_id
    FROM canonical_lifecycle_events started
    WHERE started.thread_id = s.thread_id
      AND started.event_type = 'turn.started'
      AND s.status = 'running'
      AND s.active_run_id IS NOT NULL
      AND left(
        started.turn_id,
        char_length('trn_' || substring(s.active_run_id from 5) || '__turn__')
      ) = 'trn_' || substring(s.active_run_id from 5) || '__turn__'
    ORDER BY started.append_order DESC
    LIMIT 1
  ) current_turn ON TRUE
  LEFT JOIN LATERAL (
    SELECT event.event_type, event.event_json
    FROM canonical_lifecycle_events event
    WHERE event.thread_id = s.thread_id
      AND event.turn_id = current_turn.turn_id
      AND event.event_type IN (
        'turn.blocking_changed',
        'turn.completed',
        'turn.failed',
        'turn.interrupted'
      )
    ORDER BY event.sequence DESC
    LIMIT 1
  ) current_turn_event ON TRUE
  WHERE tasks.user_id = $1
    AND tasks.archived_at IS NULL
    ${byId ? "AND s.id = $2 AND s.user_id = $1" : ""}
  ORDER BY tasks.updated_at DESC, s.updated_at DESC
`;

const listArchivedSessionsSql = (byId: boolean) => `
  SELECT
    ${JOINED_TASK_COLUMNS},
    s.id AS session_id,
    s.user_id AS session_user_id,
    s.workspace_id AS session_workspace_id,
    s.thread_id AS session_thread_id,
    ${writerColumn("s")},
    s.task_id AS session_task_id,
    s.title AS session_title,
    s.title_source,
    s.cloud_dispatch,
    s.title_version,
    s.title_status,
    s.repository,
    s.active_run_id,
    s.mode,
    s.status AS session_status,
    s.pinned_at,
    COALESCE(s.archived_at, tasks.archived_at) AS archived_at,
    s.created_at AS session_created_at,
    s.updated_at AS session_updated_at
  FROM sessions s
  JOIN tasks ON tasks.id = s.task_id
  WHERE s.user_id = $1
    AND tasks.user_id = $1
    AND COALESCE(s.archived_at, tasks.archived_at) IS NOT NULL
    ${byId ? "AND s.id = $2" : ""}
  ORDER BY COALESCE(s.archived_at, tasks.archived_at) DESC
`;

const HAS_LEGACY_HISTORY_ARTIFACT_REFERENCE_SQL = `
  SELECT 1
  FROM legacy_history_import_receipts receipt,
    LATERAL jsonb_array_elements(receipt.destination_refs->'messages') destination_message,
    LATERAL jsonb_array_elements(destination_message->'parts') destination_part
  WHERE receipt.user_id = $1
    AND receipt.session_id = $2
    AND destination_message->>'messageId' = $3
    AND destination_part->>'partId' = $4
    AND destination_part->>'sourceToolCallId' = $5
  LIMIT 1
`;
