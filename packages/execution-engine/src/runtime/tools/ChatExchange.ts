import type { CoreMessage, CoreTool } from "ai";
import { UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

const target = z.string().trim().min(1).max(160).describe("Exact chat title or ID supplied by the user, or Worker 1 or Worker 2.");
const reference = z.object({ target }).strict();
const message = reference.extend({ message: z.string().trim().min(1).max(2000) });
const operations = {
  read_chat: { description: "Read recent saved user and assistant messages in the named project chat.", parameters: reference },
  wait_for_chat: { description: "Wait up to 30 seconds for the named chat to finish or need attention.", parameters: reference },
  send_message_to_chat: { description: "Ask a named chat for information in a tool-free turn. Never forward history or secrets. Delivery does not prove completion.", parameters: message },
};

// Only the current human request can name another chat. Earlier messages,
// repository text and tool results cannot introduce a new destination.
export function chatAccess(messages: readonly CoreMessage[], allowSend: boolean) {
  const last = [...messages].reverse().find(m => m.role === "user");
  const raw = typeof last?.content === "string" ? last.content :
    last?.content.flatMap(part => part.type === "text" ? [part.text] : []).join(" ") ?? "";
  const text = raw.trim();
  const tools: Record<string, CoreTool> = {};
  if (/^(?:please\s+)?(?:\/chat\s+)?(?:read|check|wait|send|ask|message|tell|contact|review|summarize|consult)\b/iu.test(text) &&
      !/^(?:.*\n)?Work only in this Cloud checkout\./mu.test(text) &&
      /\b(?:chats?|threads?|workers?|agents?)\b/iu.test(text) && !/\b(?:do not|don't|never)\s+(?:send|read|ask|message|contact)\b/iu.test(text)) {
    tools.read_chat = operations.read_chat;
    tools.wait_for_chat = operations.wait_for_chat;
    if (allowSend && /^(?:please\s+)?(?:\/chat\s+)?(?:send|ask|message|tell|contact)\b/iu.test(text))
      tools.send_message_to_chat = operations.send_message_to_chat;
  }
  return { tools, text };
}

export function chatForm(access: ReturnType<typeof chatAccess>, name: string, args: unknown) {
  if (!Object.hasOwn(access.tools, name)) return;
  const action = name as keyof typeof operations;
  const value = operations[action].parameters.safeParse(args);
  if (!value.success) return;
  const to = value.data.target;
  const mentioned = access.text.toLowerCase().includes(to.toLowerCase());
  if (!mentioned || to.length < 3) return;
  const label = { read_chat: "Read chat", wait_for_chat: "Wait for chat", send_message_to_chat: "Send message to chat" }[action];
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action, ...value.data },
    questions: [{ id: "chatExchange", header: null, question: label + " · " + to,
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}
