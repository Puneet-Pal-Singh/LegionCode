import type { Message } from "@ai-sdk/react";
import {
  buildConversationTurns,
  resolveMessageTimestamp,
  type ConversationTurn as CanonicalConversationTurn,
} from "@legioncode/sdk";
import type { LifecycleProjection } from "@legioncode/sdk";
import type { ChatMessageMetadata } from "../chat-message/types.js";

interface MessageTimingEvent {
  phase: "request" | "response" | "finish" | "error";
  timestamp: string;
  payload: unknown;
}

export function buildLifecycleMessageMetadata(
  projection: LifecycleProjection,
  fallback: ChatMessageMetadata | undefined,
  resolveModelLabel: (modelId: string) => string,
  modeLabel: string,
): ChatMessageMetadata {
  const startedAtMs = parseTimestamp(projection.startedAt);
  const settledAtMs = parseTimestamp(
    projection.settledAt ?? projection.terminal?.occurredAt ?? null,
  );
  return {
    modeLabel: fallback?.modeLabel ?? modeLabel,
    modelLabel: projection.usage?.modelId
      ? resolveModelLabel(projection.usage.modelId)
      : fallback?.modelLabel,
    durationLabel:
      fallback?.durationLabel ??
      formatDuration(
        startedAtMs && settledAtMs && settledAtMs >= startedAtMs
          ? settledAtMs - startedAtMs
          : undefined,
      ),
    timeLabel: fallback?.timeLabel ?? messageTime(settledAtMs),
  };
}

type ConversationTurn = CanonicalConversationTurn<Message>;

interface RequestTiming {
  modelId?: string;
  startedAtMs: number;
  finishedAtMs?: number;
}

export function buildChatMessageMetadata(
  messages: Message[],
  debugEvents: MessageTimingEvent[],
  resolveModelLabel: (modelId: string) => string,
  modeLabel = "Build",
): Record<string, ChatMessageMetadata> {
  return buildTurnMessageMetadata(buildConversationTurns(messages), debugEvents, resolveModelLabel, modeLabel);
}

function buildRequestTimings(
  debugEvents: MessageTimingEvent[],
): RequestTiming[] {
  const chronological = [...debugEvents].sort(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
  );
  const requests: RequestTiming[] = [];
  const finishes: number[] = [];

  for (const event of chronological) {
    if (event.phase === "request") {
      requests.push({
        modelId: extractModelIdFromDebugPayload(event.payload),
        startedAtMs: Date.parse(event.timestamp),
      });
      continue;
    }
    if (event.phase === "finish") {
      finishes.push(Date.parse(event.timestamp));
    }
  }

  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    const finishAtMs = finishes[index];
    if (!request || !finishAtMs || Number.isNaN(finishAtMs)) {
      continue;
    }
    request.finishedAtMs = finishAtMs;
  }

  return requests;
}

function extractModelIdFromDebugPayload(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  const resolvedConfig =
    record.resolvedConfig && typeof record.resolvedConfig === "object"
      ? (record.resolvedConfig as Record<string, unknown>)
      : null;
  const requestBody =
    record.requestBody && typeof record.requestBody === "object"
      ? (record.requestBody as Record<string, unknown>)
      : null;

  const resolvedModelId = resolvedConfig?.modelId;
  if (typeof resolvedModelId === "string" && resolvedModelId.trim()) {
    return resolvedModelId;
  }

  const requestModelId = requestBody?.modelId;
  if (typeof requestModelId === "string" && requestModelId.trim()) {
    return requestModelId;
  }

  return undefined;
}

export function buildTurnMessageMetadata(
  turns: readonly ConversationTurn[],
  debugEvents: MessageTimingEvent[],
  resolveModelLabel: (modelId: string) => string,
  modeLabel: string,
): Record<string, ChatMessageMetadata> {
  const requests = buildRequestTimings(debugEvents);
  let requestIndex = 0;
  const metadata: Record<string, ChatMessageMetadata> = {};
  for (const turn of turns) {
    const request = turn.userMessage ? requests[requestIndex++] : undefined;
    const modelLabel = request?.modelId
      ? resolveModelLabel(request.modelId)
      : undefined;
    const userTimeLabel = messageTime(
      turn.userAtMs ?? request?.startedAtMs,
    );
    const durationLabel = formatDuration(resolveTurnDurationMs(turn, request));

    if (turn.userMessage) {
      metadata[turn.userMessage.id] = {
        modeLabel,
        modelLabel,
        timeLabel: userTimeLabel,
      };
    }
    for (const assistantMessage of turn.assistantMessages ?? []) {
      metadata[assistantMessage.id] = {
        modeLabel,
        modelLabel,
        durationLabel,
        timeLabel: messageTime(
          resolveMessageTimestamp(assistantMessage) ??
            request?.finishedAtMs,
        ),
      };
    }
  }
  return metadata;
}

function resolveTurnDurationMs(turn: ConversationTurn, request?: RequestTiming): number | undefined {
  if (
    turn.userAtMs &&
    turn.assistantAtMs &&
    turn.assistantAtMs >= turn.userAtMs
  ) {
    return turn.assistantAtMs - turn.userAtMs;
  }
  if (
    request?.finishedAtMs &&
    request.startedAtMs &&
    request.finishedAtMs >= request.startedAtMs
  ) {
    return request.finishedAtMs - request.startedAtMs;
  }
  return undefined;
}

let timeFormatter: Intl.DateTimeFormat | undefined;
let weekdayFormatter: Intl.DateTimeFormat | undefined;
function messageTime(timestampMs?: number): string | undefined {
  const time = formatTimestamp(timestampMs);
  if (!time || !timestampMs) return time;
  const date = new Date(timestampMs);
  if (date.toDateString() === new Date().toDateString()) return time;
  weekdayFormatter ??= new Intl.DateTimeFormat(undefined, { weekday: "long" });
  return weekdayFormatter.format(date) + " " + time;
}

export function formatTimestamp(timestampMs?: number): string | undefined {
  if (!timestampMs || !Number.isFinite(timestampMs)) {
    return undefined;
  }
  timeFormatter ??= new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const date = new Date(timestampMs);
  if (!Number.isFinite(date.getTime())) return undefined;
  const localizedTime = timeFormatter.format(date);

  return localizedTime.replace(/\b(a\.?m\.?|p\.?m\.?)\b/gi, (meridiem) =>
    meridiem.toUpperCase(),
  );
}

function parseTimestamp(value: string | null): number | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? undefined : timestamp;
}

function formatDuration(durationMs?: number): string | undefined {
  if (!durationMs || durationMs <= 0) {
    return undefined;
  }
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return `${seconds}s`;
}
