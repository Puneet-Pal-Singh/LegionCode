import type { CoreMessage, CoreTool } from "ai";
import { chatLaunchForm, childChatRequest, UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

const target = z.string().trim().min(1).max(160).describe("Copy the exact user-supplied chat title, ID, or worker label (Worker 1 through Worker 4, including Agent and Cloud variants).");
const reference = z.object({ target }).strict();
const message = reference.extend({ message: z.string().trim().min(1).max(2000) });
const operations = {
  start_child_chats: {
    description: "Start the explicitly assigned local and Cloud chats together. Returns launch receipts only. No arguments.",
    parameters: z.object({}).strict(),
  },
  read_chat: { description: "Read recent saved user and assistant messages in the named project chat.", parameters: reference },
  wait_for_chat: { description: "Wait up to 30 seconds for the named chat to finish or need attention.", parameters: reference },
  send_message_to_chat: { description: "Ask a named chat for information in a tool-free turn. Never forward history or secrets. Delivery does not prove completion.", parameters: message },
};

// Only the current human request can name another chat. Earlier messages,
// repository text and tool results cannot introduce a new destination.
export function chatAccess(messages: readonly CoreMessage[], allowSend: boolean, localChildren = false) {
  const last = [...messages].reverse().find(m => m.role === "user");
  const raw = typeof last?.content === "string" ? last.content :
    last?.content.flatMap(part => part.type === "text" ? [part.text] : []).join(" ") ?? "";
  const text = raw.trim();
  const tools: Record<string, CoreTool> = {};
  const launch = allowSend && localChildren && childChatRequest(text);
  if (launch) {
    tools.start_child_chats = operations.start_child_chats;
    if (!launch.launchOnly) tools.wait_for_chat = {
      description: "Wait up to 30 seconds for this turn's original local and Cloud attempts. No arguments.",
      parameters: operations.start_child_chats.parameters,
    };
    return { tools, text };
  }
  const command = /^(?:please\s+)?(?:\/chat\s+)?(read|check|wait|send|ask|message|tell|contact|review|summarize|consult)\b/iu.exec(text);
  const intent = command?.[1]?.toLowerCase();
  // Only the leading destination determines access. A message to a named
  // worker may itself discuss creating a Cloud worker.
  const target = text.slice(command?.[0].length ?? 0).trimStart();
  const destination = intent === "send"
    ? /^(?:the\s+)?(?:work|tasks?|assignments?|checks?|build|tests?)\s+to\s+(.+)/iu.exec(target)?.[1] : undefined;
  if (/^(?:(?:to|for)\s+)?(?:(?:a|one|two|three|four|[1-4])\s+(?:new\s+)?|new\s+)cloud\s+(?:chats?|workers?|agents?)\b/iu.test(target) ||
      (destination && /^(?:the\s+|(?:a|one|two|three|four|[1-4])\s+)?(?:new\s+)?cloud\b/iu.test(destination) &&
        !/^(?:the\s+)?cloud (?:worker|agent) [1-4]\b/iu.test(destination)))
    return { tools, text };
  if (!intent || /^Work only in this Cloud checkout\./mu.test(text) ||
      !/\b(?:chats?|threads?|workers?|agents?)\b/iu.test(text)) return { tools, text };

  // Waiting returns saved text too. Explicit read restrictions cover both
  // observations, while "do not message it" only forbids outbound delivery.
  const noRead = /\b(?:do not|don['’]t|never)\s+(?:read|inspect|access|check|review)\b(?!\s+(?:the\s+)?(?:files?|repository|workspace|shell)\b)/iu.test(text);
  const noWait = /\b(?:do not|don['’]t|never)\s+wait\b/iu.test(text);
  const noSend = /\b(?:do not|don['’]t|never)\s+(?:send|ask|message|contact|tell)\b/iu.test(text);
  if (!noRead && intent !== "wait") tools.read_chat = operations.read_chat;
  if (!noRead && !noWait) tools.wait_for_chat = operations.wait_for_chat;
  if (allowSend && !noRead && !noSend && ["send", "ask", "message", "tell", "contact"].includes(intent))
    tools.send_message_to_chat = operations.send_message_to_chat;
  return { tools, text };
}

export function chatForm(access: ReturnType<typeof chatAccess>, name: string, args: unknown) {
  if (!Object.hasOwn(access.tools, name)) return;
  const action = name as keyof typeof operations;
  if (action === "start_child_chats" || (action === "wait_for_chat" && access.tools.start_child_chats)) {
    if (!operations.start_child_chats.parameters.safeParse(args).success || !childChatRequest(access.text)) return;
    return chatLaunchForm(action);
  }
  const value = operations[action].parameters.safeParse(args);
  if (!value.success) return;
  const to = value.data.target;
  // A partial label such as Worker 3 in Worker 30 cannot authorize a slot.
  const targetLabel = to.toLowerCase();
  const mentioned = /^(?:cloud )?(?:worker|agent) [1-4]$/iu.test(targetLabel)
    ? Array.from(access.text.matchAll(/\b(?:cloud )?(?:worker|agent) [1-4]\b/giu))
      .some(match => match[0].toLowerCase() === targetLabel)
    : access.text.toLowerCase().includes(targetLabel);
  if (!mentioned || to.length < 3) return;
  const label = { read_chat: "Read chat", wait_for_chat: "Wait for chat", send_message_to_chat: "Send message to chat" }[action];
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action, ...value.data },
    questions: [{ id: "chatExchange", header: null, question: label + " · " + to,
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}
