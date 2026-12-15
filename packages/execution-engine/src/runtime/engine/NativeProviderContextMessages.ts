import type { CoreMessage } from "ai";
import { CONTEXT_COMPACTION_SUMMARY_MAX_CHARS } from "@repo/platform-protocol";
import {
  olderToolResultBoundary,
  projectTaskContext,
} from "./TaskContextProjection.js";

// A preflight allowance, not provider-measured usage. Encoding length is not
// visual token cost; measured provider usage replaces this estimate later.
const IMAGE_TOKEN_ALLOWANCE = 4_096;

interface ProviderTranscript {
  messages: readonly CoreMessage[];
  activeTaskStartIndex?: number;
}

// Pin both boundaries to the append-only transcript. Steering and new results
// must never shift the accepted projection.
export function compactionMarker(
  transcript: ProviderTranscript,
  overflow: boolean,
): string {
  const task = projectTaskContext(transcript);
  const boundary = olderToolResultBoundary(task, overflow ? 1 : 2);
  return `${overflow ? "overflow" : "standard"}:${task.activeTaskStartIndex}:${boundary}`;
}

export function buildProviderContextMessages(
  input: ProviderTranscript & { compactedContext: string | null },
): CoreMessage[] {
  if (!input.compactedContext) return [...projectTaskContext(input).messages];
  // Desktop admission supplies the human-readable summary instead of a marker.
  const marker = /^(standard|overflow):(\d+):(\d+)$/u.exec(
    input.compactedContext,
  );
  const task = projectTaskContext(
    marker
      ? {
          messages: input.messages,
          activeTaskStartIndex: Number(marker[2]),
        }
      : input,
  );
  const boundary = marker
    ? Number(marker[3])
    : olderToolResultBoundary(task, 2);
  const limit = marker?.[1] === "overflow" ? 384 : 1_024;
  return task.messages.map((message, index) => {
    if (
      index < task.activeTaskStartIndex &&
      message.role === "assistant" &&
      typeof message.content === "string"
    ) {
      return { ...message, content: boundText(message.content, limit) };
    }
    if (index >= boundary || message.role !== "tool") return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.isError
          ? part
          : { ...part, result: excerptResult(part.result, limit) },
      ),
    };
  });
}

// Only shorten text payloads. Keep structured outcomes, continuation offsets,
// attachment references and failures in their original role and call batch.
function excerptResult(result: unknown, limit: number): unknown {
  if (typeof result === "string") return boundText(result, limit);
  if (!result || typeof result !== "object" || Array.isArray(result))
    return result;
  const fields: Record<string, unknown> = { ...result };
  for (const key of ["content", "output", "text", "stdout", "stderr"]) {
    const value = fields[key];
    if (typeof value === "string") fields[key] = boundText(value, limit);
  }
  return fields;
}

export function estimateConversationTokens(
  messages: readonly CoreMessage[],
): number {
  return Math.max(
    1,
    Math.ceil(
      messages.reduce(
        (total, message) => total + 16 + readMessageText(message).length,
        0,
      ) / 4,
    ),
  );
}

export function estimateAttachmentTokens(
  messages: readonly CoreMessage[],
): number {
  return messages.reduce(
    (total, message) =>
      total +
      (Array.isArray(message.content)
        ? message.content.filter((part) => part.type === "image").length *
          IMAGE_TOKEN_ALLOWANCE
        : 0),
    0,
  );
}

export function summarizeConversationForCompaction(
  messages: readonly CoreMessage[],
  prompt: string,
  activeTaskStartIndex?: number,
): string {
  const projection = projectTaskContext({
    messages,
    ...(activeTaskStartIndex !== undefined ? { activeTaskStartIndex } : {}),
  });
  const header =
    "Earlier messages excerpted. Full results remain in the transcript.";
  return boundText(
    `${header} Active request: ${prompt} (active messages: ${projection.activeTask.length})`,
    CONTEXT_COMPACTION_SUMMARY_MAX_CHARS,
  );
}

function readMessageText(message: CoreMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((part) => {
      switch (part.type) {
        case "text":
          return part.text;
        case "image":
          return `[Image attached${part.mimeType ? `: ${part.mimeType}` : ""}]`;
        case "file":
          return `[File attached: ${part.mimeType}]`;
        case "tool-call":
          return `Tool call ${part.toolCallId} ${part.toolName}: ${JSON.stringify(part.args)}`;
        case "tool-result":
          return `Tool result ${part.toolCallId} ${part.toolName}: ${JSON.stringify(part.result)}`;
        default:
          return "";
      }
    })
    .join("\n");
}

function boundText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n[...excerpt, full text in transcript...]\n";
  const head = Math.ceil((limit - marker.length) / 2);
  return (
    text.slice(0, head) + marker + text.slice(-(limit - marker.length - head))
  );
}
