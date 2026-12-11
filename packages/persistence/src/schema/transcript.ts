import { relations, sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./identity.js";
import { workspaces } from "./workspaces.js";
import {
  buildMessagePartTypeSqlList,
  buildMessageRoleSqlList,
  buildChatTitleSourceSqlList,
  buildSessionStatusSqlList,
  buildTaskStatusSqlList,
} from "../sessions/types.js";

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "tasks_status_check",
      sql.raw(`status IN (${buildTaskStatusSqlList()})`),
    ),
    index("tasks_user_updated_idx").on(table.userId, table.updatedAt),
    index("tasks_workspace_idx").on(table.workspaceId),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    threadId: text("thread_id"),
    threadBindingSource: text("thread_binding_source"),
    currentTurnId: text("current_turn_id"),
    activityReviewTurnId: text("activity_review_turn_id"),
    activityReviewSettledAt: timestamp("activity_review_settled_at", { withTimezone: true }),
    admissionSequence: bigint("admission_sequence", { mode: "number" })
      .notNull()
      .default(0),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    titleSource: text("title_source").notNull().default("preview"),
    titleStatus: text("title_status").notNull().default("ready"),
    titleVersion: bigint("title_version", { mode: "number" })
      .notNull()
      .default(1),
    repository: text("repository"),
    activeRunId: text("active_run_id"),
    mode: text("mode").notNull().default("build"),
    status: text("status").notNull().default("idle"),
    lastSequence: bigint("last_sequence", { mode: "number" })
      .notNull()
      .default(0),
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "sessions_status_check",
      sql.raw(`status IN (${buildSessionStatusSqlList()})`),
    ),
    check(
      "sessions_activity_review_pair_check",
      sql`(${table.activityReviewTurnId} IS NULL) = (${table.activityReviewSettledAt} IS NULL)`,
    ),
    check(
      "sessions_title_source_check",
      sql.raw(`title_source IN (${buildChatTitleSourceSqlList()})`),
    ),
    check(
      "sessions_title_status_check",
      sql.raw("title_status IN ('pending', 'ready', 'failed')"),
    ),
    check(
      "sessions_thread_binding_source_check",
      sql.raw("thread_binding_source IS NULL OR thread_binding_source IN ('existing','runtime_admission','legacy_recovery')"),
    ),
    index("sessions_user_updated_idx").on(table.userId, table.updatedAt),
    uniqueIndex("sessions_thread_id_unique_idx")
      .on(table.threadId)
      .where(sql`${table.threadId} IS NOT NULL`),
    uniqueIndex("sessions_id_user_id_unique_idx").on(table.id, table.userId),
    index("sessions_user_archived_updated_idx").on(
      table.userId,
      table.archivedAt,
      table.updatedAt,
    ),
    index("sessions_user_pinned_idx").on(table.userId, table.pinnedAt),
    uniqueIndex("sessions_thread_id_unique_idx").on(table.threadId).where(sql`${table.threadId} IS NOT NULL`),
    index("sessions_task_idx").on(table.taskId),
    index("sessions_workspace_idx").on(table.workspaceId),
    index("sessions_thread_id_idx").on(table.threadId),
  ],
);

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

export const legacyHistoryImportReceipts = pgTable(
  "legacy_history_import_receipts",
  {
    sourceEnvironment: text("source_environment").notNull(),
    sourceNamespace: text("source_namespace").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceDoId: text("source_do_id"),
    sourceInstance: text("source_instance").notNull(),
    sourceStorageKey: text("source_storage_key").notNull(),
    inventorySha256: text("inventory_sha256").notNull(),
    inventoryCutoff: timestamp("inventory_cutoff", { withTimezone: true }).notNull(),
    sourceSha256: text("source_sha256").notNull(),
    githubSubject: text("github_subject").notNull(),
    userId: uuid("user_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    destinationRefs: jsonb("destination_refs").notNull(),
    sourceCreatedAt: timestamp("source_created_at", { withTimezone: true }),
    sourceRaw: bytea("source_raw").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("legacy_history_import_receipts_do_source_idx")
      .on(
      table.sourceEnvironment,
      table.sourceNamespace,
      table.sourceDoId,
      table.sourceStorageKey,
      )
      .where(sql`${table.sourceKind} = 'durable_object_export'`),
    uniqueIndex("legacy_history_import_receipts_local_source_idx")
      .on(
        table.sourceEnvironment,
        table.sourceNamespace,
        table.sourceInstance,
        table.sourceStorageKey,
      )
      .where(sql`${table.sourceKind} = 'local_wrangler_sqlite'`),
    foreignKey({
      columns: [table.sessionId, table.userId],
      foreignColumns: [sessions.id, sessions.userId],
      name: "legacy_history_import_receipts_owned_session_fk",
    }).onDelete("restrict"),
    check(
      "legacy_history_import_receipts_inventory_sha256_check",
      sql`${table.inventorySha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "legacy_history_import_receipts_source_sha256_check",
      sql`${table.sourceSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "legacy_history_import_receipts_github_subject_check",
      sql`${table.githubSubject} = '46601256'`,
    ),
    check(
      "legacy_history_import_receipts_source_identity_check",
      sql`(${table.sourceKind} = 'durable_object_export' AND ${table.sourceDoId} IS NOT NULL AND ${table.sourceDoId} <> '' AND ${table.sourceInstance} = ${table.sourceDoId}) OR (${table.sourceKind} = 'local_wrangler_sqlite' AND ${table.sourceDoId} IS NULL AND ${table.sourceInstance} <> '')`,
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    runId: text("run_id"),
    canonicalTurnId: text("canonical_turn_id"),
    canonicalRunAttemptId: text("canonical_run_attempt_id"),
    canonicalItemId: text("canonical_item_id"),
    canonicalPhase: text("canonical_phase"),
    role: text("role").notNull(),
    clientMessageId: text("client_message_id"),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "messages_role_check",
      sql.raw(`role IN (${buildMessageRoleSqlList()})`),
    ),
    uniqueIndex("messages_id_session_idx").on(table.id, table.sessionId),
    uniqueIndex("messages_session_dedupe_idx").on(
      table.sessionId,
      table.dedupeKey,
    ),
    index("messages_session_created_idx").on(table.sessionId, table.createdAt),
    index("messages_run_idx").on(table.runId),
    uniqueIndex("messages_canonical_item_phase_idx")
      .on(
        table.sessionId,
        table.canonicalTurnId,
        table.canonicalRunAttemptId,
        table.canonicalItemId,
        table.canonicalPhase,
      )
      .where(sql`${table.canonicalTurnId} IS NOT NULL`),
  ],
);

export const messageParts = pgTable(
  "message_parts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").notNull(),
    runId: text("run_id"),
    sourceEventId: text("source_event_id"),
    partType: text("part_type").notNull(),
    sessionSequence: bigint("session_sequence", { mode: "number" }).notNull(),
    contentJson: jsonb("content_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "message_parts_type_check",
      sql.raw(`part_type IN (${buildMessagePartTypeSqlList()})`),
    ),
    foreignKey({
      columns: [table.messageId, table.sessionId],
      foreignColumns: [messages.id, messages.sessionId],
      name: "message_parts_message_session_fk",
    }).onDelete("cascade"),
    uniqueIndex("message_parts_session_sequence_idx").on(
      table.sessionId,
      table.sessionSequence,
    ),
    index("message_parts_message_idx").on(table.messageId),
    index("message_parts_run_idx").on(table.runId),
    uniqueIndex("message_parts_source_event_id_idx")
      .on(table.sourceEventId)
      .where(sql`${table.sourceEventId} IS NOT NULL`),
  ],
);

export const tasksRelations = relations(tasks, ({ many }) => ({
  sessions: many(sessions),
}));

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  task: one(tasks, {
    fields: [sessions.taskId],
    references: [tasks.id],
  }),
  messages: many(messages),
}));

export const messagesRelations = relations(messages, ({ one, many }) => ({
  session: one(sessions, {
    fields: [messages.sessionId],
    references: [sessions.id],
  }),
  parts: many(messageParts),
}));

export const messagePartsRelations = relations(messageParts, ({ one }) => ({
  message: one(messages, {
    fields: [messageParts.messageId],
    references: [messages.id],
  }),
}));
