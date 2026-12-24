import { EventSequenceSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema } from "@repo/platform-protocol";

/** Fields consumed by transcript grouping; callers retain their full message type. */
export interface ConversationMessage {
  id: string;
  role: string;
  content: string;
  createdAt?: Date | string;
  data?: unknown;
}

export interface ConversationTurn<
  TMessage extends ConversationMessage = ConversationMessage,
> {
  key: string;
  turnId?: string;
  userMessage?: TMessage;
  steer?: { threadId: string; runAttemptId: string; acceptedSequence: number };
  assistantMessages?: TMessage[];
  userAtMs?: number;
  assistantAtMs?: number;
}

export function buildConversationTurns<TMessage extends ConversationMessage>(
  messages: TMessage[],
): ConversationTurn<TMessage>[] {
  const turns: ConversationTurn<TMessage>[] = [];
  const latestUserByTurnId = new Map<string, ConversationTurn<TMessage>>();
  for (const message of collapseRepeatedMessageIds(messages)) {
    const messageAtMs = resolveMessageTimestamp(message);
    const canonicalTurnId = readCanonicalTurnId(message);
    if (message.role === "user") {
      const turn: ConversationTurn<TMessage> = {
        key: message.id,
        ...(canonicalTurnId ? { turnId: canonicalTurnId } : {}),
        userMessage: message,
        steer: readSteerBoundary(message),
        userAtMs: messageAtMs,
      };
      turns.push(turn);
      if (canonicalTurnId) latestUserByTurnId.set(canonicalTurnId, turn);
      continue;
    }
    if (message.role !== "assistant") {
      continue;
    }
    const matchingCanonicalUser = canonicalTurnId
      ? latestUserByTurnId.get(canonicalTurnId)
      : undefined;
    if (matchingCanonicalUser) {
      matchingCanonicalUser.assistantMessages ??= [];
      matchingCanonicalUser.assistantMessages.push(message);
      matchingCanonicalUser.assistantAtMs = messageAtMs;
      continue;
    }
    turns.push({
      key: message.id,
      ...(canonicalTurnId ? { turnId: canonicalTurnId } : {}),
      assistantMessages: [message],
      assistantAtMs: messageAtMs,
    });
  }
  return turns;
}

/** A persisted steer is part of its original attempt, even after replay. */
function readSteerBoundary(message: ConversationMessage) {
  const identity = readMessageMetadata(message)?.canonicalIdentity;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) return;
  const fields = identity as Record<string, unknown>;
  if (typeof fields.inputId !== "string" || !fields.inputId) return;
  const sequence = EventSequenceSchema.safeParse(fields.acceptedSequence);
  const thread = ThreadIdSchema.safeParse(fields.threadId);
  const attempt = RunAttemptIdSchema.safeParse(fields.runAttemptId);
  if (sequence.success && thread.success && attempt.success) {
    return { acceptedSequence: sequence.data, threadId: thread.data, runAttemptId: attempt.data };
  }
}

/** Only use with the authenticated saved transcript for this session.
 * A local optimistic message can already carry a reserved identity. */
export function hasSubmissionReceipt(
  messages: readonly ConversationMessage[],
  clientMessageId: string,
  scope: { threadId: string; turnId: string; runAttemptId: string },
): boolean {
  return messages.some((message) => {
    if (message.role !== "user" || message.id !== clientMessageId) return false;
    const identity = readMessageMetadata(message)?.canonicalIdentity;
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) return false;
    const fields = identity as Record<string, unknown>;
    return fields.threadId === scope.threadId && fields.turnId === scope.turnId &&
      fields.runAttemptId === scope.runAttemptId;
  });
}

export function readCanonicalTurnId(
  message: ConversationMessage,
): string | null {
  const metadata = readMessageMetadata(message);
  const identity = metadata?.canonicalIdentity;
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
    return null;
  }
  const turnId = (identity as Record<string, unknown>).turnId;
  const parsed = TurnIdSchema.safeParse(turnId);
  return parsed.success ? parsed.data : null;
}

function readMessageMetadata(
  message: ConversationMessage,
): Record<string, unknown> | null {
  const data = message.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const metadata = (data as Record<string, unknown>).metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : null;
}

function collapseRepeatedMessageIds<TMessage extends ConversationMessage>(
  messages: TMessage[],
): IterableIterator<TMessage> {
  // Replacing a Map value preserves its first insertion position. Iterate
  // directly so hydration needs neither a second ID set nor a copy of the list.
  const latestById = new Map<string, TMessage>();
  for (const message of messages) {
    latestById.set(message.id, message);
  }
  return latestById.values();
}

export function resolveMessageTimestamp(
  message: ConversationMessage,
): number | undefined {
  const createdAt = message.createdAt;
  if (createdAt instanceof Date && !Number.isNaN(createdAt.getTime())) {
    return createdAt.getTime();
  }
  if (typeof createdAt === "string") {
    const parsed = Date.parse(createdAt);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return undefined;
}
