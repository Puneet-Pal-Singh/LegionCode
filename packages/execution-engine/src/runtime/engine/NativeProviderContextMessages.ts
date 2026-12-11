import type { CoreMessage } from "ai";
import { CONTEXT_COMPACTION_SUMMARY_MAX_CHARS } from "@repo/platform-protocol";
import { projectTaskContext } from "./TaskContextProjection.js";
import { IMAGE_CONTEXT_RESERVE_TOKENS } from "../lib/ImageInputBudget.js";

export function buildProviderContextMessages(input: {
  messages: readonly CoreMessage[];
  compactedContext: string | null;
  activeTaskStartIndex?: number;
}): CoreMessage[] {
  const projection = projectTaskContext({
    messages: input.messages,
    ...(input.activeTaskStartIndex !== undefined
      ? { activeTaskStartIndex: input.activeTaskStartIndex }
      : {}),
  });
  if (!input.compactedContext) return [...projection.messages];
  const history = projection.background;
  return [
    ...history.filter((message) => message.role === "system"),
    {
      role: "system",
      content: `Compacted conversation context:\n${input.compactedContext}`,
    },
    // Text summaries cannot replace pixels. Preserve historical image inputs
    // and the entire active turn, including paired tool calls and results.
    ...history.filter(hasUserImages).map(retainHistoricalImages),
    ...projection.activeTask,
  ];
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
        ? message.content.reduce((tokens, part) => {
            if (part.type === "image") return tokens + IMAGE_CONTEXT_RESERVE_TOKENS;
            if (part.type !== "tool-result") return tokens;
            const images = part.experimental_content?.filter((value) => value.type === "image");
            return tokens + (images?.length ?? 0) * IMAGE_CONTEXT_RESERVE_TOKENS;
          }, 0)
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
  const imageIndex = describeHistoricalImages(projection.background);
  const header = `Active user request: ${boundText(withoutImageData(prompt), 1_000)}\n${imageIndex}Preserved conversation excerpts:\n`;
  const transcript = projection.background
    .filter((message) => message.role !== "system")
    .map((message) => `${message.role}: ${readMessageText(message)}`)
    .join("\n");
  const activeToolProgress = projection.activeTask
    .flatMap(readToolProgress)
    .join("\n");
  const content = [
    transcript,
    activeToolProgress
      ? `Active task tool progress:\n${activeToolProgress}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    header +
    boundText(content, CONTEXT_COMPACTION_SUMMARY_MAX_CHARS - header.length)
  );
}

// Keep the relationship between earlier requests and their pixels even when
// the middle of the conversation falls outside the excerpt budget.
function describeHistoricalImages(history: readonly CoreMessage[]): string {
  let number = 0;
  const entries: string[] = [];
  for (const message of history) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    const count = message.content.filter((part) => part.type === "image").length;
    if (!count) continue;
    const start = number + 1;
    number += count;
    const caption = message.content
      .flatMap((part) => part.type === "text" ? [part.text] : [])
      .join(" ").trim();
    const label = count === 1 ? `Image ${start}` : `Images ${start}–${number}`;
    entries.push(`${label}: ${boundText(withoutImageData(caption), 160) || "(no caption)"}`);
  }
  if (!entries.length) return "";
  return `Earlier images in order (user captions):\n${boundText(entries.join("\n"), 900)}\n`;
}

function withoutImageData(text: string): string {
  return text.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[image data omitted]");
}

function describeToolData(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "string") return withoutImageData(item);
    if (item && typeof item === "object" && "type" in item && item.type === "image")
      return "[Image attached]";
    return item;
  });
}

function readToolProgress(message: CoreMessage): string[] {
  if (!Array.isArray(message.content)) return [];
  return message.content.flatMap((part) => {
    if (part.type === "tool-call") {
      return [
        `Call ${part.toolName} (${part.toolCallId}), input: ${describeToolData(part.args)}`,
      ];
    }
    if (part.type === "tool-result") {
      return [
        `Result ${part.toolName} (${part.toolCallId}), ${part.isError ? "error" : "outcome"}: ${describeToolData(part.result)}`,
      ];
    }
    return [];
  });
}

function hasUserImages(message: CoreMessage): boolean {
  return (
    message.role === "user" &&
    Array.isArray(message.content) &&
    message.content.some((part) => part.type === "image")
  );
}

function retainHistoricalImages(message: CoreMessage): CoreMessage {
  if (message.role !== "user" || !Array.isArray(message.content))
    return message;
  // Historical text is already represented by the bounded summary. Keeping
  // the entire image-bearing message would make that text impossible to compact.
  return {
    ...message,
    content: message.content.filter((part) => part.type === "image"),
  };
}

function readMessageText(message: CoreMessage): string {
  if (typeof message.content === "string") return withoutImageData(message.content);
  return message.content
    .map((part) => {
      switch (part.type) {
        case "text":
          return withoutImageData(part.text);
        case "image":
          return `[Image attached${part.mimeType ? `: ${part.mimeType}` : ""}]`;
        case "file":
          return `[File attached: ${part.mimeType}]`;
        case "tool-call":
          return `Tool call ${part.toolCallId} ${part.toolName}: ${describeToolData(part.args)}`;
        case "tool-result":
          return `Tool result ${part.toolCallId} ${part.toolName}: ${describeToolData(part.result)}`;
        default:
          return "";
      }
    })
    .join("\n");
}

function boundText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n[...omitted...]\n";
  const head = Math.ceil((limit - marker.length) / 2);
  return (
    text.slice(0, head) + marker + text.slice(-(limit - marker.length - head))
  );
}
