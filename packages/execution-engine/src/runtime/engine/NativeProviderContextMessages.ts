import type { CoreMessage } from "ai";
import { CONTEXT_COMPACTION_SUMMARY_MAX_CHARS } from "@repo/platform-protocol";
import {
  olderToolResultBoundary,
  projectTaskContext,
} from "./TaskContextProjection.js";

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
    if (index < task.activeTaskStartIndex && message.role === "user") {
      const content =
        typeof message.content === "string"
          ? compactRepetitions(message.content)
          : message.content.map((part) =>
              part.type === "text"
                ? { ...part, text: compactRepetitions(part.text) }
                : part,
            );
      return { ...message, content };
    }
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

// Collapse only exact consecutive repetitions in historical user text.
// Preserve every distinct instruction in place, including image captions.
function compactRepetitions(text: string): string {
  if (text.length <= 1_024) return text;
  const compact = text.replace(
    /(?<!\S)(\S{1,128}\s)\1{15,}/gu,
    (run: string, word: string) =>
      `${word}[repeated ${run.length / word.length} times] `,
  );
  const labeled = `Compacted conversation context:\n${compact}`;
  return labeled.length < text.length ? labeled : text;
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

export function summarizeConversationForCompaction(
  messages: readonly CoreMessage[],
  prompt: string,
  activeTaskStartIndex?: number,
): string {
  const projection = projectTaskContext({
    messages,
    ...(activeTaskStartIndex !== undefined ? { activeTaskStartIndex } : {}),
  });
  // Lifecycle progress stays out of provider input. Record the position and
  // tool name without copying output or arguments into durable summaries.
  let calls = 0;
  let completed = 0;
  let latest = "";
  for (const message of projection.activeTask) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      calls += message.content.filter(
        (part) => part.type === "tool-call",
      ).length;
    }
    if (message.role === "tool") {
      completed += message.content.length;
      latest = message.content.at(-1)?.toolName ?? latest;
    }
  }
  const header = completed
    ? `Last completed tool ${completed} of ${calls} (${boundText(withoutImageData(latest), 160)}). Full results remain in the transcript.`
    : "Earlier messages excerpted. Full results remain in the transcript.";
  const images = describeHistoricalImages(projection.background);
  const progress = `${header} Active request: `;
  const suffix = ` (active messages: ${projection.activeTask.length})${images}`;
  const remaining =
    CONTEXT_COMPACTION_SUMMARY_MAX_CHARS - progress.length - suffix.length;
  return progress + boundText(withoutImageData(prompt), remaining) + suffix;
}

// Keep a bounded index in the lifecycle summary. Provider messages retain
// their original image parts and captions independently of this text.
function describeHistoricalImages(history: readonly CoreMessage[]): string {
  let number = 0;
  const entries: string[] = [];
  for (const message of history) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    const count = message.content.filter(
      (part) => part.type === "image",
    ).length;
    if (!count) continue;
    const start = number + 1;
    number += count;
    const caption = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join(" ")
      .trim();
    const label = count === 1 ? `Image ${start}` : `Images ${start}–${number}`;
    entries.push(
      `${label}: ${boundText(withoutImageData(caption), 160) || "(no caption)"}`,
    );
  }
  if (!entries.length) return "";
  return `\nEarlier images in order (user captions):\n${boundText(entries.join("\n"), 900)}`;
}

function withoutImageData(text: string): string {
  return text.replace(
    /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
    "[image data omitted]",
  );
}

function boundText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n[...excerpt, full text in transcript...]\n";
  const head = Math.ceil((limit - marker.length) / 2);
  return (
    text.slice(0, head) + marker + text.slice(-(limit - marker.length - head))
  );
}
