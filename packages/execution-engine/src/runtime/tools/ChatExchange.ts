import type { CoreMessage, CoreTool } from "ai";
import { chatLaunchForm, childChatRequest, UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

const target = z.string().trim().min(1).max(160).describe("Exact chat title or ID supplied by the user, or Worker 1 or Worker 2.");
const reference = z.object({ target }).strict();
const message = reference.extend({ message: z.string().trim().min(1).max(2000) });
const operations = {
  create_threads: {
    description: "Call once with {} to start the user-assigned local and Cloud threads together. Never retry. Returns launch receipts only.",
    parameters: z.object({}).strict(),
  },
  read_chat: { description: "Read recent saved user and assistant messages in the named project chat.", parameters: reference },
  wait_for_chat: { description: "Wait up to 30 seconds for the named chat to finish or need attention.", parameters: reference },
  thread_send: { description: "Ask the exact user-named project thread for information once in a tool-free turn. Never retry an uncertain send. Never forward history or secrets. Delivery does not prove completion.", parameters: message },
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
    tools.create_threads = operations.create_threads;
    if (!launch.launchOnly) tools.wait_for_chat = {
      description: "Wait up to 30 seconds for this turn's original local and Cloud attempts. No arguments.",
      parameters: operations.create_threads.parameters,
    };
    return { tools, text };
  }
  const intent = /^(?:please\s+)?(?:\/chat\s+)?(read|check|wait|send|ask|message|tell|contact|review|summarize|consult)\b/iu.exec(text)?.[1]?.toLowerCase();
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
    tools.thread_send = operations.thread_send;
  return { tools, text };
}

// One access object belongs to one active task. A new call ID must not
// repeat a launch or send after an uncertain receipt.
const dispatched = new WeakSet<ReturnType<typeof chatAccess>>();

// Match the addressee, never a second name inside the message body.
function addressedTo(text: string, target: string) {
  const command = /^(?:please\s+)?(?:\/chat\s+)?(?:send|ask|message|tell|contact)\s+/iu.exec(text);
  if (!command) return false;
  const recipient = text.slice(command[0].length)
    .replace(/^(?:(?:a\s+)?message\s+)?(?:to\s+)?(?:the\s+)?/iu, "")
    .replace(/^(?:chat|thread)\s+(?:(?:named|called)\s+)?/iu, "");
  const quoted = /^(?:"([^"]+)"|“([^”]+)”|'([^']+)'|\x60([^\x60]+)\x60)/u.exec(recipient);
  const worker = /^(?:cloud )?(?:worker|agent) [12](?=:|[,.!?]?(?:\s|$))/iu.exec(recipient);
  const name = quoted?.slice(1).find(Boolean) ?? worker?.[0] ??
    recipient.split(/[:\n]|[,.!?](?=\s|$)|\s+(?:to|for|about|if|whether|what|when|where|why|how|that|saying|please)\b/iu, 1)[0];
  return name?.trim().toLowerCase() === target.toLowerCase();
}

export function chatForm(access: ReturnType<typeof chatAccess>, name: string, args: unknown) {
  if (!Object.hasOwn(access.tools, name)) return;
  const action = name as keyof typeof operations;
  if (action === "create_threads" || (action === "wait_for_chat" && access.tools.create_threads)) {
    if (!operations.create_threads.parameters.safeParse(args).success || !childChatRequest(access.text)) return;
    if (action === "wait_for_chat") return chatLaunchForm(action);
    if (dispatched.has(access)) return;
    dispatched.add(access);
    return chatLaunchForm("start_child_chats");
  }
  const value = operations[action].parameters.safeParse(args);
  if (!value.success) return;
  const to = value.data.target;
  const mentioned = access.text.toLowerCase().includes(to.toLowerCase());
  if (!mentioned || to.length < 3) return;
  if (action === "thread_send") {
    if (dispatched.has(access) || !addressedTo(access.text, to)) return;
    dispatched.add(access);
  }
  const label = { read_chat: "Read chat", wait_for_chat: "Wait for chat", thread_send: "Send message to chat" }[action];
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action: action === "thread_send" ? "send_message_to_chat" : action, ...value.data },
    questions: [{ id: "chatExchange", header: null, question: label + " · " + to,
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}
