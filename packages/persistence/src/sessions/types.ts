import {
  CHAT_TITLE_SOURCES,
  type ChatTitleSource,
  type JsonValue,
} from "@repo/shared-types";
import type { ActivityContext, HostedWriter, HostedSession, TurnId } from "@repo/platform-protocol";

export const TASK_STATUSES = ["active", "archived"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const SESSION_STATUSES = [
  "idle",
  "running",
  "completed",
  "paused",
  "failed",
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const MESSAGE_ROLES = ["system", "user", "assistant", "tool"] as const;
export type TranscriptMessageRole = (typeof MESSAGE_ROLES)[number];

export const MESSAGE_PART_TYPES = [
  "text",
  "tool_call",
  "tool_result",
  "activity",
  "compaction_summary",
  "raw",
] as const;
export type TranscriptMessagePartType = (typeof MESSAGE_PART_TYPES)[number];

export function buildSqlList(values: readonly string[]): string {
  return values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", ");
}

export function buildTaskStatusSqlList(): string {
  return buildSqlList(TASK_STATUSES);
}

export function buildSessionStatusSqlList(): string {
  return buildSqlList(SESSION_STATUSES);
}

export function buildChatTitleSourceSqlList(): string {
  return buildSqlList(CHAT_TITLE_SOURCES);
}

export function buildMessageRoleSqlList(): string {
  return buildSqlList(MESSAGE_ROLES);
}

export function buildMessagePartTypeSqlList(): string {
  return buildSqlList(MESSAGE_PART_TYPES);
}

export interface TaskRecord {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface SessionRecord {
  writer?: HostedWriter;
  dispatch?: HostedSession["dispatch"];
  id: string;
  userId: string;
  workspaceId: string | null;
  threadId: string | null;
  taskId: string;
  title: string;
  titleSource: ChatTitleSource;
  titleVersion?: number;
  titleStatus?: "pending" | "ready" | "failed";
  repository: string | null;
  activeRunId: string | null;
  /** Run admitted for the session's canonical current turn, including terminal turns. */
  latestRunId?: string | null;
  activityContext?: ActivityContext;
  mode: string;
  /** List/read projection may derive approval waiting from lifecycle events. */
  status: SessionStatus | "waiting_for_approval";
  waitingForInputTurnId?: TurnId | null;
  pinnedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TranscriptMessagePartRecord {
  id: string;
  messageId: string;
  sessionId: string;
  runId: string | null;
  type: TranscriptMessagePartType;
  sessionSequence: number;
  content: JsonValue;
  createdAt: string;
}

export interface TranscriptMessageRecord {
  id: string;
  sessionId: string;
  runId: string | null;
  role: TranscriptMessageRole;
  clientMessageId: string | null;
  createdAt: string;
  parts: TranscriptMessagePartRecord[];
}

export interface EnsureTranscriptSessionInput {
  writer?: HostedWriter;
  dispatch?: HostedSession["dispatch"];
  sessionId: string;
  userId: string;
  workspaceId?: string | null;
  threadId?: string | null;
  taskId?: string | null;
  title?: string | null;
  titleSource?: ChatTitleSource | null;
  repository?: string | null;
  activeRunId?: string | null;
  mode?: string | null;
  status?: SessionStatus | null;
}

export interface AppendTranscriptMessageInput extends EnsureTranscriptSessionInput {
  runId?: string | null;
  role: TranscriptMessageRole;
  clientMessageId?: string | null;
  dedupeKey: string;
  parts: Array<{
    type: TranscriptMessagePartType;
    content: JsonValue;
  }>;
}

export interface AppendExistingTranscriptMessageInput {
  sessionId: string;
  runId?: string | null;
  role: TranscriptMessageRole;
  clientMessageId?: string | null;
  dedupeKey: string;
  parts: Array<{
    type: TranscriptMessagePartType;
    content: JsonValue;
  }>;
}

export interface LegacyHistoryImportMessage {
  role: TranscriptMessageRole;
  sourceMessageId: string | null;
  createdAt: Date | null;
  parts: Array<{
    type: TranscriptMessagePartType;
    content: JsonValue;
    sourcePartId: string | null;
    sourceToolCallId: string | null;
  }>;
}

export interface LegacyHistoryImportRecord {
  sourceKind: "durable_object_export" | "local_wrangler_sqlite";
  sourceDoId: string | null;
  sourceInstance: string;
  sourceConversationId: string | null;
  sourceStorageKey: string;
  sourceSha256: string;
  sourceCreatedAt: Date | null;
  sourceRaw: Uint8Array;
  messages: LegacyHistoryImportMessage[];
}

export interface LegacyHistoryImportInput {
  sourceEnvironment: string;
  sourceNamespace: string;
  inventorySha256: string;
  inventoryCutoff: Date;
  githubSubject: string;
  userId: string;
  sessionTitle: string;
  records: LegacyHistoryImportRecord[];
}

export interface LegacyHistoryImportResult {
  importedRecords: number;
  duplicateRecords: number;
  importedMessages: number;
  importedParts: number;
  sessions: Array<{
    sourceKind: LegacyHistoryImportRecord["sourceKind"];
    sourceInstance: string;
    sourceConversationId: string | null;
    sessionId: string;
  }>;
}

export interface ListTranscriptInput {
  sessionId: string;
  userId?: string | null;
  runId?: string | null;
  cursor?: number | null;
  snapshot?: number | null;
  limit?: number | null;
}

export interface ListTranscriptResult {
  messages: TranscriptMessageRecord[];
  nextCursor: number | null;
  snapshot: number;
  supersededTurnIds: string[];
  sessionFound: boolean;
}

export interface ListSessionsResult {
  tasks: TaskRecord[];
  sessions: SessionRecord[];
}

export type SessionScopeLookup =
  | { sessionId: string; includeArchived?: boolean }
  | { threadId: string };
export type SessionScope = Pick<SessionRecord,
  "id" | "userId" | "workspaceId" | "threadId" | "taskId" | "repository" | "activeRunId">;

export interface TranscriptRepository {
  findSessionScope(userId: string, lookup: SessionScopeLookup): Promise<SessionScope | null>;
  ensureSession(input: EnsureTranscriptSessionInput): Promise<SessionRecord>;
  updateSessionStatus(input: {
    userId: string;
    sessionId: string;
    status: SessionStatus;
  }): Promise<SessionRecord | null>;
  updateAutomatedSessionTitle(input: {
    userId: string;
    sessionId: string;
    title: string;
    titleSource: "preview" | "generated";
    titleStatus?: "pending" | "ready" | "failed";
    expectedTitleVersion?: number;
    initialOnly?: boolean;
  }): Promise<SessionRecord | null>;
  renameSessionTitle(input: {
    userId: string;
    sessionId: string;
    title: string;
    titleSource: "user";
  }): Promise<SessionRecord | null>;
  pinSession(userId: string, sessionId: string): Promise<SessionRecord | null>;
  unpinSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null>;
  archiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null>;
  unarchiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null>;
  deleteArchivedSession(userId: string, sessionId: string): Promise<boolean>;
  appendMessage(
    input: AppendTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord>;
  appendMessageToExistingSession(
    input: AppendExistingTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord>;
  listTranscript(input: ListTranscriptInput): Promise<ListTranscriptResult>;
  /** Verifies an imported transcript part against its immutable server receipt. */
  hasLegacyHistoryArtifactReference?(input: {
    sessionId: string;
    userId: string;
    messageId: string;
    partId: string;
    toolCallId: string;
  }): Promise<boolean>;
  getCanonicalAssistantMessageId?(input: {
    sessionId: string;
    userId: string;
    turnId: string;
    phase: "commentary" | "final_answer";
  }): Promise<string | null>;
  /** A session filter limits the result to that session and its parent task. */
  listSessions(userId: string, sessionId?: string): Promise<ListSessionsResult>;
  listArchivedSessions(userId: string, sessionId?: string): Promise<SessionRecord[]>;
  transaction<T>(
    callback: (repository: TranscriptRepository) => Promise<T>,
  ): Promise<T>;
}

export class InvalidTranscriptSnapshotError extends Error {
  constructor() {
    super("Transcript cursor or snapshot is outside the committed session watermark");
    this.name = "InvalidTranscriptSnapshotError";
  }
}
