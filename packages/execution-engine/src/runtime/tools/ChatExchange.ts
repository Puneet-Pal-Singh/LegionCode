import type { CoreMessage, CoreTool } from "ai";
import { chatLaunchForm, childChatRequest, UserInputRequestSchema } from "@repo/platform-protocol";
import { z } from "zod";

// The delivery form is replayable. Reject credentials before creating it.
const sensitive = /\bbearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|api[_-]?key|token|secret|authorization)\s*[:=]|\b(?:gh[pousr]_|github_pat_|sk-[a-zA-Z0-9])[a-zA-Z0-9_-]{14,}/iu;
const target = z.string().trim().min(1).max(160).describe("Copy the exact user-supplied chat title, ID, or worker label (Worker 1 through Worker 4, including Agent and Cloud variants).");
const reference = z.object({ target }).strict();
const message = reference.extend({ message: z.string().trim().min(1).max(2000) });
export const chatLaunchTool = "start_child_chats";
export const chatSendTool = "send_message_to_chat";

const operations = {
  [chatLaunchTool]: {
    description: "Call once with {}. Never retry. Start the explicitly assigned local and Cloud chats together. Returns launch receipts only. No arguments.",
    parameters: z.object({}).strict(),
  },
  read_chat: { description: "Read recent saved user and assistant messages in the named project chat.", parameters: reference },
  wait_for_chat: { description: "Wait up to 30 seconds for the named chat to finish or need attention.", parameters: reference },
  [chatSendTool]: { description: "Ask a named chat for information once in a tool-free turn. Never retry uncertain delivery. Never forward history or secrets. Delivery does not prove completion.", parameters: message },
};

export function isChatTool(name: string) {
  return Object.hasOwn(operations, name);
}

export function offeredLaunches(tools: Readonly<Record<string, CoreTool>>) {
  const has = (name: string) => Object.hasOwn(tools, name) && Boolean(tools[name]);
  const pair = has(chatLaunchTool);
  return {
    pair,
    proposal: has("propose_cloud_work"),
    launchOnly: pair && !has("wait_for_chat"),
    pairWait: has("wait_for_chat") && (pair || tools.wait_for_chat?.parameters === operations[chatLaunchTool].parameters),
    workspace: has("subagent_spawn") || has("spawn_agent"),
    evidence: has("spawn_agents"),
  };
}

// Reserve numbered labels for linked slots. Never fall back to a title
// when a number is malformed or is only a prefix of a longer identifier.
const workerLabel = /^(?:cloud )?(?:worker|agent) [1-4](?=:|[,.!?]?(?:\s|$))/iu;

// A title can contain ordinary message words or begin with a worker label.
// Only a quote boundary, colon or new line can separate it from a body.
// A conjunction immediately after the addressee is ambiguous. Require
// a colon before a message that starts with an alternative recipient.
const anotherRecipient = /^(?:\s+(?:and|or)\b|\s*[&/]|,\s*(?:(?:and|or)\s+)?(?:the\s+)?(?:parent chat|chat|thread|(?:cloud )?(?:worker|agent)|\d+)\b)/iu;

function explicitTitle(value: string, allowSlot = false) {
  const quoted = /^(?:"([^"]+)"|“([^”]+)”|'([^']+)'|\x60([^\x60]+)\x60)(?=:|[,.!?]?(?:\s|$))/u.exec(value);
  if (quoted && anotherRecipient.test(value.slice(quoted[0].length))) return;
  if (!quoted && /^["“'\x60]/u.test(value)) return;
  const name = quoted?.slice(1).find(Boolean) ?? value.split(/[:\r\n]/u, 1)[0];
  const title = name?.trim();
  // A slash command names the whole destination before the separator.
  if (allowSlot && !quoted && title && workerLabel.exec(title)?.[0] === title) return [title];
  // Exact numbered labels are reserved by the client for linked slots.
  if (!title || /^(?:cloud\s+)?(?:worker|agent)\s+\d+$/iu.test(title) ||
      (!quoted && /(?:,|\s+(?:and|or))\s+(?:chat|thread|(?:cloud )?(?:worker|agent))\b/iu.test(title))) return;
  return [title];
}

function requestedTargets(request: string, outbound: boolean, chatCommand: boolean) {
  if (chatCommand) return explicitTitle(request, true);
  const destination = outbound ? request : request.replace(
    /^(?:for\s+)?(?:(?:the|a|an)\s+)?(?:(?:latest|recent|pending)\s+)?(?:messages?|repl(?:y|ies)|updates?|status|responses?)\s+(?:of|from|in|for)\s+/iu, "");
  const recipient = destination
    .replace(/^(?:(?:a|the)\s+)?(?:message|work|tasks?|assignments?|checks?|build|tests?)\s+to\s+/iu, "")
    .replace(/^(?:(?:to|for|on|from)\s+)?(?:the\s+)?/iu, "");
  const prefix = /^(?:chat|thread)\s+(?:(?:named|called)\s+)?/iu.exec(recipient);
  if (prefix) return explicitTitle(recipient.slice(prefix[0].length));
  // Possessives qualify observations only. Leave explicit titles intact.
  const subject = outbound ? recipient : recipient.replace(
    /['’]s\s+(?:(?:pending|latest|recent)\s+)?(?:repl(?:y|ies)|responses?|messages?|updates?|status|results?|progress)\b/giu, "");
  const first = workerLabel.exec(subject)?.[0];
  if (first) {
    const labels = [first];
    // Only an observation may address a list. Never scan the body of a send.
    let rest = subject.slice(first.length);
    if (outbound && anotherRecipient.test(rest)) return;
    while (!outbound) {
      const separator = /^(?:,\s*(?:and\s+)?|\s+and\s+)/iu.exec(rest);
      if (!separator) break;
      rest = rest.slice(separator[0].length);
      const next = workerLabel.exec(rest)?.[0];
      if (!next) break;
      labels.push(next);
      rest = rest.slice(next.length);
    }
    return labels;
  }
  const parent = /^parent chat(?=:|[,.!?]?(?:\s|$))/iu.exec(subject);
  if (parent && !(outbound && anotherRecipient.test(subject.slice(parent[0].length)))) return [parent[0]];
}

// Only the current human request can name another chat. Earlier messages,
// repository text and tool results cannot introduce a new destination.
export function chatAccess(messages: readonly CoreMessage[], allowSend: boolean, localChildren = false) {
  const last = [...messages].reverse().find(m => m.role === "user");
  const raw = typeof last?.content === "string" ? last.content :
    last?.content.flatMap(part => part.type === "text" ? [part.text] : []).join(" ") ?? "";
  const text = raw.trim();
  const tools: Record<string, CoreTool> = {};
  const access: {
    tools: typeof tools;
    text: string;
    targets?: string[];
    dispatched: boolean;
    chatRequested: boolean;
  } = { tools, text, dispatched: false, chatRequested: false };
  const launch = childChatRequest(text);
  if (launch) {
    access.chatRequested = true;
    if (!allowSend || !localChildren) return access;
    tools[chatLaunchTool] = operations[chatLaunchTool];
    if (!launch.launchOnly) tools.wait_for_chat = {
      description: "Wait up to 30 seconds for this turn's original local and Cloud attempts. No arguments.",
      parameters: operations[chatLaunchTool].parameters,
    };
    return access;
  }
  const command = /^(?:please\s+)?(?:\/chat\s+)?(read|check|wait|send|ask|message|tell|contact|review|summarize|consult)\b/iu.exec(text);
  const intent = command?.[1]?.toLowerCase();
  // Only the leading destination determines access. A message to a named
  // worker may itself discuss creating a Cloud worker.
  const target = text.slice(command?.[0].length ?? 0).trimStart();
  const chatCommand = /\/chat\s/iu.test(command?.[0] ?? "");
  const destination = intent === "send"
    ? /^(?:the\s+)?(?:work|tasks?|assignments?|checks?|build|tests?)\s+to\s+(.+)/iu.exec(target)?.[1] : undefined;
  const outgoing = !!intent && ["send", "ask", "message", "tell", "contact"].includes(intent);
  const newCloud = /^(?:(?:to|for)\s+)?(?:(?:a|one|two|three|four|[1-4])\s+(?:new\s+)?|new\s+)cloud\s+(?:chats?|workers?|agents?)\b(?!\s+(?:\d|named\b|called\b))/iu;
  // Both direct requests and “send work to …” use the same destination
  // rule. A bare Cloud destination is only meaningful for an assignment.
  const cloudTarget = destination ?? target;
  if (!chatCommand && outgoing && (newCloud.test(cloudTarget) ||
      (destination && /^(?:the\s+)?cloud(?:$|[.:,!?]|\s+(?:to|for|and|with)\b)/iu.test(destination)))) return access;
  if (!intent || /^Work only in this Cloud checkout\./mu.test(text) ||
      !/\b(?:chats?|threads?|workers?|agents?)\b/iu.test(text)) return access;

  // A denied or ambiguous exchange must not become a Cloud proposal.
  access.chatRequested = true;
  const targets = requestedTargets(target, outgoing, chatCommand);
  if (!targets || targets.some(label => sensitive.test(label))) return access;
  access.targets = targets;

  // Waiting returns saved text too. Explicit read restrictions cover both
  // observations, while "do not message it" only forbids outbound delivery.
  const noRead = /\b(?:do not|don['’]t|never)\s+(?:read|inspect|access|check|review)\b(?!\s+(?:the\s+)?(?:files?|repository|workspace|shell)\b)/iu.test(text);
  const noWait = /\b(?:do not|don['’]t|never)\s+wait\b/iu.test(text);
  const noSend = /\b(?:do not|don['’]t|never)\s+(?:send|ask|message|contact|tell)\b/iu.test(text);
  if (!noRead && intent !== "wait") tools.read_chat = operations.read_chat;
  if (!noRead && !noWait) tools.wait_for_chat = operations.wait_for_chat;
  if (outgoing && allowSend && !noRead && !noSend)
    tools[chatSendTool] = operations[chatSendTool];
  return access;
}

export function chatForm(access: ReturnType<typeof chatAccess>, name: string, args: unknown) {
  if (!Object.hasOwn(access.tools, name)) return;
  const action = name as keyof typeof operations;
  if (action === chatLaunchTool || (action === "wait_for_chat" && access.tools[chatLaunchTool])) {
    if (!operations[chatLaunchTool].parameters.safeParse(args).success || !childChatRequest(access.text)) return;
    if (action === chatLaunchTool) {
      if (access.dispatched) return;
      access.dispatched = true;
    }
    return chatLaunchForm(action === chatLaunchTool ? "start_child_chats" : action);
  }
  const value = operations[action].parameters.safeParse(args);
  if (!value.success) return;
  const requested = value.data.target.toLowerCase();
  const to = access.targets?.find(label => label.toLowerCase() === requested);
  if (!to || to.length < 3) return;
  // Consume authorization before handing off, even if the receipt never arrives.
  if (action === chatSendTool) {
    if (access.dispatched || !("message" in value.data) || typeof value.data.message !== "string" ||
        sensitive.test(value.data.message)) return;
    access.dispatched = true;
  }
  const label = { read_chat: "Read chat", wait_for_chat: "Wait for chat", [chatSendTool]: "Send message to chat" }[action];
  return UserInputRequestSchema.parse({
    prompt: null, chatExchange: { action: action === chatSendTool ? "send_message_to_chat" : action, ...value.data, target: to },
    questions: [{ id: "chatExchange", header: null, question: label + " · " + to,
      required: true, multiple: false, allowCustom: true, customMultiple: false, maxAnswerLength: 8192, options: [] }],
  });
}
