import type { Message } from "@ai-sdk/react";
import type { ConversationHistoryDisplayRecord } from "@legioncode/sdk";

/** Pure chat presentation over SDK-classified saved history; no reads or runtime state. */
export function convertConversationHistoryMessages(records: ConversationHistoryDisplayRecord[]): Message[] {
  const messages: Message[] = [];
  for (const { source, parts } of records) {
    if (source.role !== "user" && source.role !== "assistant") continue;
    const converted: Message = {
      id: source.id,
      role: source.role,
      content: "",
      createdAt: new Date(source.createdAt),
    };
    for (const part of parts) {
      if (part.kind === "text") {
        converted.content += part.text ?? "";
      } else if (
        source.role === "assistant" &&
        part.kind === "tool_call" &&
        part.toolName === "create_code_artifact" &&
        part.toolCallId &&
        part.args !== undefined
      ) {
        converted.toolInvocations ??= [];
        converted.toolInvocations.push({
          state: "result",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          args: part.args,
          result: null,
        });
      }
    }
    if (source.data?.metadata) Object.assign(converted, { data: { metadata: source.data.metadata } });
    messages.push(converted);
  }
  return messages;
}
