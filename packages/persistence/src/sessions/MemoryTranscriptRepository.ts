import { assertWriterRetry, MAX_SESSION_WRITERS, SessionWriterConflictError, validateWriter } from "./sessionWriter.js";
import { effectiveSessionArchive } from "./sessionArchive.js";
import type {
  AppendExistingTranscriptMessageInput,
  AppendTranscriptMessageInput,
  EnsureTranscriptSessionInput,
  ListSessionsResult,
  ListTranscriptInput,
  ListTranscriptResult,
  SessionRecord,
  SessionScope,
  SessionScopeLookup,
  TaskRecord,
  TranscriptMessageRecord,
  TranscriptRepository,
} from "./types.js";
import { InvalidTranscriptSnapshotError } from "./types.js";
import {
  assertHasParts,
  firstSequence,
  lastSequence,
} from "./transcriptUtils.js";

interface Clock {
  now(): Date;
}

const systemClock: Clock = {
  now: () => new Date(),
};

export class MemoryTranscriptRepository implements TranscriptRepository {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly messagesBySessionId = new Map<
    string,
    TranscriptMessageRecord[]
  >();
  private readonly messageIdByDedupeKeyBySessionId = new Map<
    string,
    Map<string, string>
  >();
  private readonly sequenceBySessionId = new Map<string, number>();
  private idCounter = 0;

  constructor(private readonly clock: Clock = systemClock) {}

  async ensureSession(
    input: EnsureTranscriptSessionInput,
  ): Promise<SessionRecord> {
    const now = this.clock.now().toISOString();
    const existing = this.sessions.get(input.sessionId);
    const taskId = input.taskId ?? existing?.taskId ?? input.sessionId;
    const priorTask = this.tasks.get(taskId);
    if ((existing && existing.userId !== input.userId) ||
        (priorTask && priorTask.userId !== input.userId)) {
      throw new SessionWriterConflictError();
    }
    if (input.dispatch && (existing && JSON.stringify(existing.dispatch) !== JSON.stringify(input.dispatch) ||
      [...this.sessions.values()].some(item => item.userId === input.userId && item.id !== input.sessionId &&
        item.dispatch?.requestId === input.dispatch?.requestId))) throw new Error("Cloud dispatch conflict.");
    const writer = input.writer === undefined ? existing?.writer : validateWriter(input);
    if (writer && input.writer !== undefined) {
      const parent = this.readUserSession(input.userId, writer.parentSessionId);
      const parentTask = parent && this.tasks.get(parent.taskId);
      if (!parent || parent.writer || parent.archivedAt || !parentTask ||
          parentTask.userId !== input.userId || parentTask.archivedAt || parentTask.status !== "active" ||
          parentTask.workspaceId !== input.workspaceId || parent.workspaceId !== input.workspaceId ||
          parent.repository !== input.repository) throw new SessionWriterConflictError();
      if (existing) {
        assertWriterRetry(input, writer, existing);
        if (!priorTask || priorTask.archivedAt || priorTask.status !== "active" ||
            priorTask.workspaceId !== input.workspaceId) throw new SessionWriterConflictError();
        return existing;
      }
      if (priorTask || this.writerCount(parent.id) >= MAX_SESSION_WRITERS) {
        throw new SessionWriterConflictError();
      }
    }
    if (priorTask && input.workspaceId !== undefined && input.workspaceId !== priorTask.workspaceId &&
        Array.from(this.sessions.values()).some(session =>
          session.taskId === taskId && (session.writer || this.writerCount(session.id)))) {
      throw new SessionWriterConflictError();
    }
    if (existing && (existing.writer || this.writerCount(existing.id)) &&
        (taskId !== existing.taskId ||
         (input.threadId !== undefined && existing.threadId !== null && input.threadId !== existing.threadId) ||
         (input.workspaceId !== undefined && input.workspaceId !== existing.workspaceId) ||
         (input.repository !== undefined && input.repository !== existing.repository))) {
      throw new SessionWriterConflictError();
    }
    const task = this.upsertTask({ ...input, taskId }, now);
    const titleSource =
      existing?.titleSource ?? input.titleSource ?? "preview";
    const session = {
      ...(writer ? { writer } : {}),
      dispatch: existing?.dispatch ?? input.dispatch,
      id: input.sessionId,
      userId: input.userId,
      workspaceId: readNullableInput(
        input.workspaceId,
        existing?.workspaceId ?? null,
      ),
      threadId: readNullableInput(input.threadId, existing?.threadId ?? null),
      taskId: task.id,
      title: existing?.title ?? input.title ?? task.title,
      titleSource,
      titleVersion: existing?.titleVersion ?? 1,
      titleStatus: existing?.titleStatus ?? "ready",
      repository: readNullableInput(
        input.repository,
        existing?.repository ?? null,
      ),
      activeRunId: readNullableInput(
        input.activeRunId,
        existing?.activeRunId ?? null,
      ),
      mode: input.mode ?? existing?.mode ?? "build",
      status: input.status ?? existing?.status ?? "idle",
      pinnedAt: existing?.pinnedAt ?? null,
      archivedAt: existing?.archivedAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    } satisfies SessionRecord;

    this.sessions.set(session.id, session);
    return session;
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
    return this.updateSessionTitle(input, input.titleSource);
  }

  async updateSessionStatus(input: {
    userId: string;
    sessionId: string;
    status: SessionRecord["status"];
  }): Promise<SessionRecord | null> {
    const session = this.readUserSession(input.userId, input.sessionId);
    if (!session) {
      return null;
    }
    const now = this.clock.now().toISOString();
    return this.storeSession({
      ...session,
      status: input.status,
      updatedAt: now,
    });
  }

  async renameSessionTitle(input: {
    userId: string;
    sessionId: string;
    title: string;
    titleSource: "user";
  }): Promise<SessionRecord | null> {
    return this.updateSessionTitle(input, "user");
  }

  async pinSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    const session = this.readUserSession(userId, sessionId);
    if (!session || effectiveSessionArchive(session, this.tasks.get(session.taskId))) {
      return null;
    }
    const now = this.clock.now().toISOString();
    return this.storeSession({
      ...session,
      pinnedAt: now,
      updatedAt: now,
    });
  }

  async unpinSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    const session = this.readUserSession(userId, sessionId);
    if (!session) {
      return null;
    }
    const now = this.clock.now().toISOString();
    return this.storeSession({ ...session, pinnedAt: null, updatedAt: now });
  }

  async archiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    const session = this.readUserSession(userId, sessionId);
    if (!session || effectiveSessionArchive(session, this.tasks.get(session.taskId))) {
      return null;
    }
    const now = this.clock.now().toISOString();
    return this.storeSession({
      ...session,
      pinnedAt: null,
      archivedAt: now,
      updatedAt: now,
    });
  }

  async unarchiveSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionRecord | null> {
    const session = this.readUserSession(userId, sessionId);
    const task = session ? this.tasks.get(session.taskId) : undefined;
    if (!session || !task || task.userId !== userId || !effectiveSessionArchive(session, task)) return null;
    const siblings = Array.from(this.sessions.values()).filter((candidate) => candidate.taskId === task.id);
    if (siblings.some((candidate) => candidate.userId !== userId)) return null;
    const now = this.clock.now().toISOString();
    if (task.archivedAt) {
      for (const sibling of siblings) {
        if (sibling.id !== sessionId && !sibling.archivedAt) this.storeSession({ ...sibling, archivedAt: task.archivedAt });
      }
      this.tasks.set(task.id, { ...task, archivedAt: null, status: "active", updatedAt: now });
    }
    return this.storeSession({ ...session, archivedAt: null, updatedAt: now });
  }

  async deleteArchivedSession(
    userId: string,
    sessionId: string,
  ): Promise<boolean> {
    const session = this.readUserSession(userId, sessionId);
    if (!session || !effectiveSessionArchive(session, this.tasks.get(session.taskId))) {
      return false;
    }

    this.sessions.delete(sessionId);
    for (const child of this.sessions.values()) {
      if (child.writer?.parentSessionId === sessionId) {
        const { writer, ...detached } = child;
        this.sessions.set(child.id, detached);
      }
    }
    this.messagesBySessionId.delete(sessionId);
    this.messageIdByDedupeKeyBySessionId.delete(sessionId);
    this.sequenceBySessionId.delete(sessionId);

    const taskHasSessions = Array.from(this.sessions.values()).some(
      (candidate) => candidate.taskId === session.taskId,
    );
    if (!taskHasSessions) {
      this.tasks.delete(session.taskId);
    }
    return true;
  }

  async appendMessage(
    input: AppendTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord> {
    await this.ensureSession(input);
    return this.appendMessageToStore(input);
  }

  async appendMessageToExistingSession(
    input: AppendExistingTranscriptMessageInput,
  ): Promise<TranscriptMessageRecord> {
    if (!this.sessions.has(input.sessionId)) {
      throw new Error(`Transcript session not found: ${input.sessionId}`);
    }
    return this.appendMessageToStore(input);
  }

  async listTranscript(
    input: ListTranscriptInput,
  ): Promise<ListTranscriptResult> {
    const limit = input.limit ?? 100;
    const cursor = input.cursor ?? 0;
    const session = this.sessions.get(input.sessionId);
    const sessionFound = Boolean(
      session && (!input.userId || session.userId === input.userId),
    );
    if (!sessionFound) {
      return { messages: [], nextCursor: null, snapshot: 0, supersededTurnIds: [], sessionFound: false };
    }
    const allMessages = this.readSessionMessages(input);
    const snapshot = input.snapshot ?? Math.max(
      0,
      ...allMessages.flatMap((message) => message.parts.map((part) => part.sessionSequence)),
    );
    if (
      !Number.isSafeInteger(snapshot) ||
      snapshot < 0 ||
      snapshot > Math.max(0, ...allMessages.flatMap((message) => message.parts.map((part) => part.sessionSequence))) ||
      (input.cursor != null && (!Number.isSafeInteger(input.cursor) || input.cursor < 0 || input.cursor > snapshot))
    ) {
      throw new InvalidTranscriptSnapshotError();
    }
    const inSnapshot = allMessages
      .map((message) => ({
        ...message,
        parts: message.parts.filter((part) => part.sessionSequence <= snapshot),
      }))
      .filter((message) => message.parts.length > 0);
    const supersededTurnIds = new Set<string>();
    for (const message of inSnapshot) {
      const identity = readCanonicalIdentity(message);
      if (identity?.revisionOfTurnId) supersededTurnIds.add(identity.revisionOfTurnId);
    }
    const messages = inSnapshot
      .filter((message) => firstSequence(message) > cursor)
      .sort((left, right) => firstSequence(left) - firstSequence(right))
      .slice(0, limit);
    const lastMessage = messages[messages.length - 1];

    return {
      messages,
      nextCursor:
        messages.length >= limit && lastMessage
          ? firstSequence(lastMessage)
          : null,
      snapshot,
      supersededTurnIds: [...supersededTurnIds],
      sessionFound: true,
    };
  }

  async getCanonicalAssistantMessageId(input: {
    sessionId: string;
    userId: string;
    turnId: string;
    phase: "commentary" | "final_answer";
  }): Promise<string | null> {
    const session = this.sessions.get(input.sessionId);
    if (!session || session.userId !== input.userId) return null;
    const messages = this.readSessionMessages({ sessionId: input.sessionId });
    const found = messages.find((message) =>
      message.role === "assistant" &&
      readCanonicalIdentity(message)?.turnId === input.turnId &&
      message.parts.some((part) => {
        if (!part.content || typeof part.content !== "object" || Array.isArray(part.content)) return false;
        const metadata = (part.content as Record<string, unknown>).metadata;
        return !!metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
          (metadata as Record<string, unknown>).phase === input.phase;
      }),
    );
    return found?.id ?? null;
  }

  async findSessionScope(userId: string, lookup: SessionScopeLookup): Promise<SessionScope | null> {
    const byId = "sessionId" in lookup;
    const session = byId
      ? this.sessions.get(lookup.sessionId)
      : Array.from(this.sessions.values()).find(row => row.threadId === lookup.threadId && row.userId === userId);
    if (!session || session.userId !== userId) return null;
    const task = this.tasks.get(session.taskId);
    if (!task || task.userId !== userId) return null;
    if (!(byId && lookup.includeArchived) && (session.archivedAt !== null || task.archivedAt !== null)) return null;
    const { id, workspaceId, threadId, taskId, repository, activeRunId } = session;
    return { id, userId, workspaceId, threadId, taskId, repository, activeRunId };
  }

  async listSessions(userId: string, sessionId?: string): Promise<ListSessionsResult> {
    const selected = sessionId === undefined ? undefined : this.sessions.get(sessionId);
    if (sessionId !== undefined &&
        (!selected || selected.userId !== userId || selected.archivedAt !== null)) {
      return { tasks: [], sessions: [] };
    }
    const tasks = Array.from(this.tasks.values())
      .filter((task) => task.userId === userId)
      .filter((task) => !selected || task.id === selected.taskId)
      .filter((task) => task.archivedAt === null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const visibleTaskIds = new Set(tasks.map((task) => task.id));
    const sessions = (selected ? [selected] : Array.from(this.sessions.values()))
      .filter((session) => session.userId === userId)
      .filter((session) => session.archivedAt === null)
      .filter((session) => visibleTaskIds.has(session.taskId))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

    return { tasks, sessions };
  }

  async listArchivedSessions(userId: string, sessionId?: string): Promise<SessionRecord[]> {
    return Array.from(this.sessions.values())
      .filter((session) => sessionId === undefined || session.id === sessionId)
      .filter((session) => session.userId === userId)
      .filter((session) => this.tasks.get(session.taskId)?.userId === userId)
      .map((session) => ({ ...session, archivedAt: effectiveSessionArchive(session, this.tasks.get(session.taskId)) }))
      .filter((session) => session.archivedAt !== null)
      .sort((left, right) =>
        (right.archivedAt ?? "").localeCompare(left.archivedAt ?? ""),
      );
  }

  async transaction<T>(
    callback: (repository: TranscriptRepository) => Promise<T>,
  ): Promise<T> {
    const snapshot = this.createSnapshot();
    try {
      return await callback(this);
    } catch (error) {
      this.restoreSnapshot(snapshot);
      throw error;
    }
  }

  private createSnapshot() {
    return {
      tasks: new Map(this.tasks),
      sessions: new Map(this.sessions),
      messagesBySessionId: new Map(
        Array.from(this.messagesBySessionId, ([sessionId, messages]) => [
          sessionId,
          messages.map((message) => ({ ...message, parts: [...message.parts] })),
        ]),
      ),
      messageIdByDedupeKeyBySessionId: new Map(
        Array.from(
          this.messageIdByDedupeKeyBySessionId,
          ([sessionId, messageIds]) => [sessionId, new Map(messageIds)],
        ),
      ),
      sequenceBySessionId: new Map(this.sequenceBySessionId),
      idCounter: this.idCounter,
    };
  }

  private restoreSnapshot(snapshot: ReturnType<typeof this.createSnapshot>): void {
    replaceMap(this.tasks, snapshot.tasks);
    replaceMap(this.sessions, snapshot.sessions);
    replaceMap(this.messagesBySessionId, snapshot.messagesBySessionId);
    replaceMap(
      this.messageIdByDedupeKeyBySessionId,
      snapshot.messageIdByDedupeKeyBySessionId,
    );
    replaceMap(this.sequenceBySessionId, snapshot.sequenceBySessionId);
    this.idCounter = snapshot.idCounter;
  }

  private writerCount(parentId: string): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.writer?.parentSessionId === parentId) count++;
    }
    return count;
  }

  private upsertTask(
    input: EnsureTranscriptSessionInput,
    now: string,
  ): TaskRecord {
    const taskId = input.taskId ?? input.sessionId;
    const existing = this.tasks.get(taskId);
    const task = {
      id: taskId,
      userId: input.userId,
      workspaceId: readNullableInput(
        input.workspaceId,
        existing?.workspaceId ?? null,
      ),
      title: input.title ?? existing?.title ?? "Untitled task",
      status: existing?.status ?? "active",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      archivedAt: existing?.archivedAt ?? null,
    } satisfies TaskRecord;

    this.tasks.set(task.id, task);
    return task;
  }

  private updateSessionTitle(
    input: {
      userId: string;
      sessionId: string;
      title: string;
      titleSource: SessionRecord["titleSource"];
      titleStatus?: "pending" | "ready" | "failed";
      expectedTitleVersion?: number;
      initialOnly?: boolean;
    },
    titleSource: SessionRecord["titleSource"],
  ): SessionRecord | null {
    const session = this.readUserSession(input.userId, input.sessionId);
    if (!session) {
      return null;
    }
    const isAutomatedTitle =
      titleSource === "preview" || titleSource === "generated";
    if (isAutomatedTitle && session.titleSource === "user") {
      return null;
    }
    if (
      isAutomatedTitle &&
      input.expectedTitleVersion !== undefined &&
      session.titleVersion !== input.expectedTitleVersion
    ) {
      return null;
    }
    if (
      isAutomatedTitle && input.initialOnly && session.titleVersion !== 1
    ) {
      return null;
    }
    const now = this.clock.now().toISOString();
    return this.storeSession({
      ...session,
      title: input.title,
      titleSource,
      titleStatus: input.titleStatus ?? "ready",
      titleVersion: (session.titleVersion ?? 1) + 1,
      updatedAt: now,
    });
  }

  private readUserSession(
    userId: string,
    sessionId: string,
  ): SessionRecord | null {
    const session = this.sessions.get(sessionId);
    return session?.userId === userId ? session : null;
  }

  private storeSession(session: SessionRecord): SessionRecord {
    this.sessions.set(session.id, session);
    return session;
  }

  private appendMessageToStore(
    input: AppendExistingTranscriptMessageInput,
  ): TranscriptMessageRecord {
    assertHasParts(input.parts);
    const messages = this.messagesBySessionId.get(input.sessionId) ?? [];
    const dedupeKeys = this.readDedupeKeys(input.sessionId);
    const existingMessageId = dedupeKeys.get(input.dedupeKey);
    if (existingMessageId) {
      const existing = messages.find(
        (message) => message.id === existingMessageId,
      );
      if (!existing) {
        throw new Error(
          `Transcript message not found for dedupe key: ${input.dedupeKey}`,
        );
      }
      return existing;
    }

    const now = this.clock.now().toISOString();
    const message = {
      id: this.nextId("message"),
      sessionId: input.sessionId,
      runId: input.runId ?? null,
      role: input.role,
      clientMessageId: input.clientMessageId ?? null,
      createdAt: now,
      parts: input.parts.map((part) => ({
        id: this.nextId("part"),
        messageId: "",
        sessionId: input.sessionId,
        runId: input.runId ?? null,
        type: part.type,
        sessionSequence: this.nextSequence(input.sessionId),
        content: part.content,
        createdAt: now,
      })),
    } satisfies TranscriptMessageRecord;

    const hydratedMessage = {
      ...message,
      parts: message.parts.map((part) => ({ ...part, messageId: message.id })),
    };
    this.messagesBySessionId.set(input.sessionId, [
      ...messages,
      hydratedMessage,
    ]);
    dedupeKeys.set(input.dedupeKey, hydratedMessage.id);
    return hydratedMessage;
  }

  private readSessionMessages(
    input: ListTranscriptInput,
  ): TranscriptMessageRecord[] {
    const session = this.sessions.get(input.sessionId);
    if (input.userId && session?.userId !== input.userId) {
      return [];
    }

    const messages = this.messagesBySessionId.get(input.sessionId) ?? [];
    if (!input.runId) {
      return messages;
    }
    return messages.filter((message) => message.runId === input.runId);
  }

  private nextSequence(sessionId: string): number {
    const next = (this.sequenceBySessionId.get(sessionId) ?? 0) + 1;
    this.sequenceBySessionId.set(sessionId, next);
    return next;
  }

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}-${this.idCounter}`;
  }

  private readDedupeKeys(sessionId: string): Map<string, string> {
    const existing = this.messageIdByDedupeKeyBySessionId.get(sessionId);
    if (existing) {
      return existing;
    }
    const created = new Map<string, string>();
    this.messageIdByDedupeKeyBySessionId.set(sessionId, created);
    return created;
  }
}

function readCanonicalIdentity(
  message: TranscriptMessageRecord,
): { turnId?: string; revisionOfTurnId?: string } | null {
  for (const part of message.parts) {
    if (
      part.type !== "text" ||
      !part.content ||
      typeof part.content !== "object" ||
      Array.isArray(part.content)
    ) continue;
    const content = part.content as Record<string, unknown>;
    const metadata = content.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    const identity = (metadata as Record<string, unknown>).canonicalIdentity;
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) continue;
    const record = identity as Record<string, unknown>;
    return {
      ...(typeof record.turnId === "string" ? { turnId: record.turnId } : {}),
      ...(typeof record.revisionOfTurnId === "string" ? { revisionOfTurnId: record.revisionOfTurnId } : {}),
    };
  }
  return null;
}

function readNullableInput<T>(
  value: T | null | undefined,
  fallback: T | null,
): T | null {
  return value === undefined ? fallback : value;
}

function replaceMap<TKey, TValue>(
  target: Map<TKey, TValue>,
  source: Map<TKey, TValue>,
): void {
  target.clear();
  for (const [key, value] of source) {
    target.set(key, value);
  }
}
