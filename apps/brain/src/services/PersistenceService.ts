import type { CoreMessage } from "ai";
import type { ChatImageAttachmentRef, JsonValue } from "@repo/shared-types";
import { isCloudExploreRun, type TurnScopeBootstrap } from "@repo/platform-protocol";
import type {
  AdmitTurnWithPromptInput,
  AppendRunEventInput,
  RunEventRecord,
  RunRecord,
  RunRepository,
  RunStatus,
  TranscriptRepository,
  TranscriptMessageRecord,
  TurnAdmissionRecord,
  UpsertRunStepInput,
} from "@repo/persistence";
import { pruneToolResults } from "@legioncode/context-pruner";
import { checkParent, initialReview } from "./turn-admissions/ReviewedWorker";
import { Env } from "../types/ai";
import { DomainError, ValidationError } from "../domain/errors";
import { withTranscriptRepository } from "./sessions/TranscriptPersistenceFactory";
import { withRunRepository } from "./runs/RunPersistenceFactory";
import {
  buildRedactedMessageText,
  messageHasImageParts,
} from "./chat/ImageMessageRedactor";
import { persistChatMessageImages } from "./chat/ChatMessageImagePersistence";
import { formatDiagnosticLogLine } from "../lib/diagnostic-log";
import { assertHostedNativeRootAdmissionAllowed, withTurnAdmissionRepository } from "./turn-admissions/TurnAdmissionPersistenceFactory";

interface PersistMessageContext {
  userId?: string;
  workspaceId?: string;
  title?: string;
  repository?: string;
  identity?: TurnScopeBootstrap;
}

type TranscriptPersistenceOperation =
  | "persistUserMessage"
  | "persistConversation";

export class TranscriptPersistenceError extends DomainError {
  constructor(
    operation: TranscriptPersistenceOperation,
    _cause: unknown,
    correlationId?: string,
  ) {
    super(
      "TRANSCRIPT_PERSISTENCE_FAILED",
      "Transcript persistence failed",
      503,
      true,
      correlationId,
      {
        operation,
      },
    );
  }
}

export interface EnsureRunInput {
  id: string;
  userId: string;
  workspaceId?: string | null;
  sessionId: string;
  taskId: string;
  status?: RunStatus;
  mode?: string;
  providerId?: string | null;
  modelId?: string | null;
  branch?: string | null;
  baseCommitSha?: string | null;
  headCommitSha?: string | null;
}

export class PersistenceService {
  constructor(private env: Env) {}

  async ensureTranscriptSession(input: {
    sessionId: string;
    userId: string;
    workspaceId?: string | null;
    threadId?: string | null;
    taskId?: string | null;
    title?: string | null;
    repository?: string | null;
  }): Promise<void> {
    await withTranscriptRepository(this.env, async (repository) => {
      await repository.ensureSession({
        sessionId: input.sessionId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        threadId: input.threadId,
        taskId: input.taskId ?? input.sessionId,
        title: input.title,
        repository: input.repository,
        status: "idle",
      });
    });
  }

  async ensureRun(input: EnsureRunInput): Promise<RunRecord> {
    return await withRunRepository(this.env, async (repository) => {
      return await repository.ensureRun(input);
    });
  }

  async appendRunEvent(input: {
    runId: string;
    sessionId: string;
    eventType: string;
    payload: JsonValue;
    idempotencyKey?: string | null;
  }): Promise<RunEventRecord> {
    return await withRunRepository(this.env, async (repository) => {
      return await repository.appendEvent(input);
    });
  }

  async writeRunProjection(input: {
    event: AppendRunEventInput;
    step?: UpsertRunStepInput;
  }): Promise<RunEventRecord> {
    return await withRunRepository(this.env, async (repository) =>
      repository.transaction(async (txRepository) => {
        const event = await txRepository.appendEvent(input.event);
        if (input.step) {
          await txRepository.upsertStep(resolveRunStepIndex(input.step, event));
        }
        return event;
      }),
    );
  }

  private async generateIdempotencyKey(
    sessionId: string,
    runId: string,
    role: string,
    content: string,
  ): Promise<string> {
    const data = `${sessionId}:${runId}:${role}:${content}`;
    const msgUint8 = new TextEncoder().encode(data);
    const hashBuffer = await crypto.subtle.digest("SHA-256", msgUint8);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async persistUserMessage(
    sessionId: string,
    runId: string,
    message: CoreMessage,
    context: PersistMessageContext = {},
  ): Promise<TranscriptMessageRecord> {
    try {
      console.log(
        formatDiagnosticLogLine("chat/persistence", "user-message-entered", {
          runId,
          sessionId,
          role: message.role,
          messageId: readClientMessageId(message),
          hasImages: messageHasImageParts(message),
          repository: context.repository ?? null,
          workspaceId: context.workspaceId ?? null,
        }),
      );
      const content = buildPersistenceDedupeContent(message);
      const idempotencyKey = await this.generateMessageIdempotencyKey(
        sessionId,
        runId,
        message,
        content,
      );
      const imageRefs = await persistChatMessageImages(this.env, {
        sessionId,
        userId: context.userId,
        revisionOfTurnId: context.identity?.revisionOfTurnId,
        message,
        idempotencyKey,
      });

      const persistedMessage = await this.persistMessage({
        sessionId,
        runId,
        message,
        idempotencyKey,
        context,
        imageRefs,
      });
      console.log(
        formatDiagnosticLogLine("chat/persistence", "user-message-persisted", {
          runId,
          sessionId,
          role: message.role,
          inputMessageId: readClientMessageId(message),
          persistedMessageId: persistedMessage.id,
          dedupeKey: idempotencyKey,
        }),
      );
      return persistedMessage;
    } catch (error) {
      console.error(
        formatDiagnosticLogLine("chat/persistence", "user-message-failed", {
          runId,
          sessionId,
          role: message.role,
          messageId: readClientMessageId(message),
          error,
        }),
      );
      if (error instanceof DomainError) throw error;
      throw new TranscriptPersistenceError("persistUserMessage", error);
    }
  }

  async assertNativeRootAdmissionAllowed(input: {
    readonly sessionId: string; readonly runId: string; readonly userId: string;
    readonly workspaceId: string; readonly identity: TurnScopeBootstrap; readonly message: CoreMessage;
  }): Promise<void> {
    const clientMessageId = readClientMessageId(input.message);
    if (!clientMessageId) throw new ValidationError(
      "A stable client message id is required before turn admission.", "CLIENT_MESSAGE_ID_REQUIRED",
    );
    await assertHostedNativeRootAdmissionAllowed(this.env, {
      userId: input.userId, workspaceId: input.workspaceId, sessionId: input.sessionId,
      threadId: input.identity.threadId, clientMessageId, runId: input.runId,
      turnId: input.identity.turnId, runAttemptId: input.identity.runAttemptId,
    });
  }

  /** A dispatched session stays a worker even when a follow-up has a fresh run ID. */
  async isIndependentSession(userId: string, sessionId: string, workspaceId: string, threadId: string): Promise<boolean> {
    return withTranscriptRepository(this.env, async (repository) => {
      const { sessions } = await repository.listSessions(userId, sessionId);
      return sessions.some(session => session.id === sessionId && session.userId === userId &&
        session.workspaceId === workspaceId && session.threadId === threadId &&
        !session.archivedAt && !session.dispatch);
    });
  }

  async admitUserTurn(input: {
    sessionId: string;
    runId: string;
    userId: string;
    workspaceId: string;
    taskId: string;
    identity: TurnScopeBootstrap;
    message: CoreMessage;
    mode: string;
    productMode?: string;
    proactiveDelegation?: boolean;
    providerId?: string | null;
    modelId?: string | null;
    branch?: string | null;
  }): Promise<{ id: string; run: RunRecord; admission: TurnAdmissionRecord }> {
    const clientMessageId = readClientMessageId(input.message);
    if (!clientMessageId) {
      throw new ValidationError(
        "A stable client message id is required before turn admission.",
        "CLIENT_MESSAGE_ID_REQUIRED",
      );
    }
    await this.assertNativeRootAdmissionAllowed(input);
    const content = buildPersistenceDedupeContent(input.message);
    const dedupeKey = await this.generateMessageIdempotencyKey(
      input.sessionId,
      input.runId,
      input.message,
      content,
    );
    const imageRefs = await persistChatMessageImages(this.env, {
      sessionId: input.sessionId,
      userId: input.userId,
      message: input.message,
      idempotencyKey: dedupeKey,
      revisionOfTurnId: input.identity.revisionOfTurnId,
    });
    const requestFingerprint = await this.generateIdempotencyKey(
      input.sessionId,
      input.identity.turnId,
      `${clientMessageId}:${input.identity.revisionOfTurnId ?? "root"}:${input.mode}:${input.providerId ?? ""}:${input.modelId ?? ""}:${input.branch ?? ""}`,
      // Keep the original fingerprint for omitted and explicitly disabled preferences.
      `${content}:${JSON.stringify(input.message)}${input.proactiveDelegation === true ? ":proactiveDelegation=true" : ""}`,
    );

    const publication: AdmitTurnWithPromptInput = {
      executionRoute: "native",
      sessionId: input.sessionId,
      clientMessageId,
      turnId: input.identity.turnId,
      runAttemptId: input.identity.runAttemptId,
      runId: input.runId,
      requestFingerprint,
      userId: input.userId,
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      mode: input.mode,
      providerId: input.providerId,
      modelId: input.modelId,
      branch: input.branch,
      runStatus: "running",
      promptMessage: {
        role: "user",
        clientMessageId,
        dedupeKey,
        parts: coreMessageToTranscriptParts(
          input.message,
          input.identity,
          imageRefs,
        ),
      },
    };
    const review = await initialReview(this.env, input, input.runId, clientMessageId, input.identity.revisionOfTurnId);
    if (review && (input.productMode !== review.permission || input.proactiveDelegation ||
        typeof input.message.content !== "string" || input.branch !== review.destination.branch ||
        input.mode !== (isCloudExploreRun(review.runId) ? "plan" : "build")))
      throw new DomainError("CLOUD_REVIEW_CONFLICT", "Cloud worker permissions changed.", 409);
    if (review?.source.kind === "hosted") {
      // Publish under the live parent's cancellation gate, then read back
      // only the original admission. Never repeat publication on a lost ACK.
      const id = await checkParent(this.env, input.sessionId, input.workspaceId, review, publication);
      const admission = await withTurnAdmissionRepository(this.env, store => store.getByTurnId(input.identity.turnId));
      const run = await withRunRepository(this.env, store => store.getRun(input.runId, input.userId));
      if (!id || !run || run.sessionId !== input.sessionId || run.workspaceId !== input.workspaceId ||
          admission?.state !== "admitted" || admission.runId !== input.runId || admission.userId !== input.userId ||
          admission.workspaceId !== input.workspaceId || admission.sessionId !== input.sessionId ||
          admission.clientMessageId !== clientMessageId || admission.runAttemptId !== input.identity.runAttemptId ||
          admission.threadId !== input.identity.threadId || admission.requestFingerprint !== requestFingerprint)
        throw new DomainError("CLOUD_ADMISSION_UNCONFIRMED", "Cloud admission could not be confirmed.", 409);
      return { id, run, admission };
    }
    const result = await withTurnAdmissionRepository(this.env, store => store.admitWithPrompt(publication));
    return { id: result.promptMessageId, run: result.run, admission: result.admission };
  }

  async findFirstPersistedUserMessage(input: {
    sessionId: string;
    userId: string;
  }): Promise<TranscriptMessageRecord | null> {
    let cursor: number | null = 0;

    while (cursor !== null) {
      const page = await withTranscriptRepository(this.env, (repository) =>
        repository.listTranscript({
          sessionId: input.sessionId,
          userId: input.userId,
          cursor,
          limit: 100,
        }),
      );
      const firstUserMessage = page.messages.find(
        (message) => message.role === "user",
      );
      if (firstUserMessage) {
        return firstUserMessage;
      }
      cursor = page.nextCursor;
    }

    return null;
  }

  async persistConversation(
    sessionId: string,
    runId: string,
    messages: CoreMessage[],
    correlationId: string,
  ): Promise<void> {
    console.log(
      `[Brain:${correlationId}] Persisting conversation. Total: ${messages.length} messages`,
    );
    const roles = messages.map((m) => m.role).join(" -> ");
    console.log(`[Brain:${correlationId}] Message Roles: ${roles}`);

    try {
      const prunedHistory = pruneToolResults(messages);
      console.log(
        `[Brain:${correlationId}] Pruned for context sync: ${prunedHistory.length} messages`,
      );

      const latestMessage = prunedHistory.at(-1);
      if (latestMessage) {
        await this.persistLatestConversationMessage(
          sessionId,
          runId,
          latestMessage,
        );
        console.log(`[Brain:${correlationId}] History Sync Successful`);
      }
    } catch (error) {
      console.error(`[Brain:${correlationId}] History Sync Failed:`, error);
      throw new TranscriptPersistenceError(
        "persistConversation",
        error,
        correlationId,
      );
    }
  }

  private async persistLatestConversationMessage(
    sessionId: string,
    runId: string,
    message: CoreMessage,
  ): Promise<void> {
    await withTranscriptRepository(this.env, async (repository) => {
      await repository.transaction(async (txRepo) => {
        const content = buildPersistenceDedupeContent(message);
        const idempotencyKey = await this.generateMessageIdempotencyKey(
          sessionId,
          runId,
          message,
          content,
        );
        await this.persistMessage(
          {
            sessionId,
            runId,
            message,
            idempotencyKey,
            context: {},
          },
          txRepo,
        );
      });
    });
  }

  private async persistMessage(
    input: {
      sessionId: string;
      runId: string;
      message: CoreMessage;
      idempotencyKey: string;
      context: PersistMessageContext;
      imageRefs?: ChatImageAttachmentRef[];
    },
    repository?: TranscriptRepository,
  ): Promise<TranscriptMessageRecord> {
    if (repository) {
      return await this.doPersistMessage(input, repository);
    }

    return await withTranscriptRepository(this.env, async (repo) =>
      this.doPersistMessage(input, repo),
    );
  }

  private async doPersistMessage(
    input: {
      sessionId: string;
      runId: string;
      message: CoreMessage;
      idempotencyKey: string;
      context: PersistMessageContext;
      imageRefs?: ChatImageAttachmentRef[];
    },
    repository: TranscriptRepository,
  ): Promise<TranscriptMessageRecord> {
    const parts = coreMessageToTranscriptParts(
      input.message,
      input.context.identity,
      input.imageRefs,
    );
    const clientMessageId = readClientMessageId(input.message);
    console.log(
      `[chat/persistence] sessionId=${input.sessionId} runId=${input.runId} role=${input.message.role} clientMessageId=${clientMessageId ?? "missing"} dedupeKey=${input.idempotencyKey} status=append-started`,
    );
    if (input.context.userId) {
      const record = await repository.appendMessage({
        sessionId: input.sessionId,
        runId: input.runId,
        userId: input.context.userId,
        workspaceId: input.context.workspaceId,
        title: input.context.title,
        repository: input.context.repository,
        activeRunId: input.runId,
        status: "running",
        role: input.message.role,
        clientMessageId,
        dedupeKey: input.idempotencyKey,
        parts,
      });
      console.log(
        `[chat/persistence] sessionId=${input.sessionId} runId=${input.runId} messageId=${record.id} role=${record.role} clientMessageId=${record.clientMessageId ?? "missing"} status=appended`,
      );
      return record;
    }

    const record = await repository.appendMessageToExistingSession({
      sessionId: input.sessionId,
      runId: input.runId,
      role: input.message.role,
      clientMessageId,
      dedupeKey: input.idempotencyKey,
      parts,
    });
    console.log(
      `[chat/persistence] sessionId=${input.sessionId} runId=${input.runId} messageId=${record.id} role=${record.role} clientMessageId=${record.clientMessageId ?? "missing"} status=appended-existing-session`,
    );
    return record;
  }

  private async generateMessageIdempotencyKey(
    sessionId: string,
    runId: string,
    message: CoreMessage,
    content: string,
  ): Promise<string> {
    return await this.generateIdempotencyKey(
      sessionId,
      runId,
      readClientMessageId(message) ?? message.role,
      content,
    );
  }
}

function resolveRunStepIndex(
  step: UpsertRunStepInput,
  event: RunEventRecord,
): UpsertRunStepInput {
  if (step.stepIndex > 0) {
    return step;
  }
  return {
    ...step,
    stepIndex: event.sequence,
  };
}

function coreMessageToTranscriptParts(
  message: CoreMessage,
  identity?: TurnScopeBootstrap,
  imageRefs: ChatImageAttachmentRef[] = [],
): Array<{
  type: "text" | "raw";
  content: JsonValue;
}> {
  if (typeof message.content === "string") {
    return [
      {
        type: "text",
        content: buildTranscriptTextContent(
          message.content,
          identity,
          imageRefs,
        ),
      },
    ];
  }

  if (
    (message.role === "user" && Array.isArray(message.content)) ||
    messageHasImageParts(message) ||
    imageRefs.length > 0
  ) {
    return [
      {
        type: "text",
        content: buildTranscriptTextContent(
          buildRedactedMessageText(message),
          identity,
          imageRefs,
        ),
      },
    ];
  }

  return [{ type: "raw", content: toJsonValue(message.content) }];
}

function buildTranscriptTextContent(
  text: string,
  identity?: TurnScopeBootstrap,
  imageRefs: ChatImageAttachmentRef[] = [],
): Record<string, JsonValue> {
  return {
    text,
    ...(identity || imageRefs.length > 0
      ? {
          metadata: {
            ...(identity ? { canonicalIdentity: toJsonValue(identity) } : {}),
            ...(imageRefs.length > 0
              ? { imageAttachments: toJsonValue(imageRefs) }
              : {}),
          },
        }
      : {}),
  };
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return Number.isFinite(value) || typeof value !== "number" ? value : null;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }

  if (typeof value === "object") {
    const output: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) {
        output[key] = toJsonValue(item);
      }
    }
    return output;
  }

  return null;
}

function buildPersistenceDedupeContent(message: CoreMessage): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  if (messageHasImageParts(message)) {
    return buildRedactedMessageText(message);
  }
  return JSON.stringify(message.content);
}

function readClientMessageId(message: CoreMessage): string | null {
  const candidate = message as { id?: unknown };
  return typeof candidate.id === "string" ? candidate.id : null;
}
