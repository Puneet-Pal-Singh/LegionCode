import type { CoreMessage, CoreTool } from "ai";
import { chatLaunchForm, childChatRequest, UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

const target = z.string().trim().min(1).max(160).describe("Exact chat title or ID supplied by the user, or Worker 1 or Worker 2.");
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
  const command = /^(?:please\s+)?(?:\/chat\s+)?(read|check|wait|send|ask|message|tell|contact|review|summarize|consult)\s+/iu.exec(text);
  const intent = command?.[1]?.toLowerCase();
  if (!command || !intent || /^Work only in this Cloud checkout\./mu.test(text) ||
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
  return { tools, text, destination: chatDestination(intent, text.slice(command[0].length)) };
}

// Parse one destination from the command, never from a message body or later instructions.
function chatDestination(intent: string, args: string) {
  const rest = args.replace(/^(?:(?:a )?message to |to |for )?(?:the )?/iu, "");
  const named = /^(?:chat|thread)(?: named| called)?(?:\s*:\s*|\s+)/iu.exec(rest);
  if (!named && !/^(?:(?:cloud )?(?:worker|agent) |parent chat\b)/iu.test(rest)) return;
  const name = rest.slice(named?.[0].length ?? 0);
  const restriction = /,\s+(?:do not|don['’]t|never)\b/iu;
  const quoted = /^(?:(["'`])(.+?)\1|“([^”]+)”)/u.exec(name);
  if (quoted) {
    const [tail = ""] = name.slice(quoted[0].length).split(restriction);
    if (/^(?:$|[.!?。！？]$|[:;]\s|\s+(?:for|about|to)\s)/iu.test(tail)) return quoted[2] ?? quoted[3];
    return;
  }
  if (/^["'`“]|[\r\n]/u.test(name)) return;
  // Only quotes protect instruction-like text inside a title.
  const [address] = name.split(restriction);
  if (!address) return;
  const title = named ? address : address.replace(/[.!?。！？]$/u, "");
  if (intent === "ask") {
    const recipient = title.replace(/\s+for (?:a |the )?(?:status|update|status update)$/iu, "");
    if (recipient !== title) return recipient;
  }
  if (!named && (intent === "ask" || intent === "tell")) {
    const direct = /^((?:cloud )?(?:worker|agent) \d+|parent chat)\s+(?:for|about|to)\s+/iu.exec(title);
    if (direct) return direct[1];
  }
  if (intent === "send" || intent === "message") {
    const parts = title.split(/:\s+/u);
    return parts.length <= 2 ? parts[0] : undefined;
  }
  if (intent === "wait") return title.replace(/\s+to (?:finish|complete|reply)[.!?]?$/iu, "");
  return title;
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
  if (to.length < 3 || access.destination !== to) return;
  const label = { read_chat: "Read chat", wait_for_chat: "Wait for chat", send_message_to_chat: "Send message to chat" }[action];
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action, ...value.data },
    questions: [{ id: "chatExchange", header: null, question: label + " · " + to,
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}
