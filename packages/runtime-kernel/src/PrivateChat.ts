import {
  PrivateChatRequestSchema, PrivateChatResultSchema, UserInputRequestSchema,
  type ItemId, type PrivateChatRequest, type PrivateChatResult, type UserInputRequest,
} from "@repo/platform-protocol";
import { RuntimeKernelError } from "./errors.js";

export type ChatOwner = {
  userId: string; workspaceId: string; threadId: string; turnId: string; runAttemptId: string;
};

type Entry = { result: PrivateChatResult; claimed: boolean; signal: AbortSignal };
const pending = new Map<string, Entry>();
const key = (owner: ChatOwner, requestId: string, itemId: ItemId) =>
  JSON.stringify([owner.userId, owner.workspaceId, owner.threadId, owner.turnId, owner.runAttemptId, requestId, itemId]);

export function openChat(owner: ChatOwner, requestId: string, itemId: ItemId, input: UserInputRequest, signal: AbortSignal) {
  const chat = input.chatExchange;
  if (!chat || (chat.action !== "send_message_to_chat" && chat.action !== "start_child_chats")) return;
  const id = key(owner, requestId, itemId);
  if (chat.privateRef || pending.has(id) || signal.aborted)
    throw new RuntimeKernelError("invalid_tool_input", "Chat claim unavailable");
  const { threadId, turnId, runAttemptId } = owner;
  const privateRef = crypto.randomUUID();
  const result = PrivateChatResultSchema.parse({
    review: "chat", threadId, turnId, runAttemptId, requestId, itemId, privateRef,
    action: chat.action, claimToken: crypto.randomUUID(),
    ...(chat.action === "send_message_to_chat" && { message: chat.message }),
  });
  const form = UserInputRequestSchema.parse({
    ...input, chatExchange: { action: chat.action, target: chat.target, privateRef },
  });
  const entry = { result, claimed: false, signal };
  pending.set(id, entry);
  const release = () => { if (pending.get(id) === entry) pending.delete(id); };
  signal.addEventListener("abort", release, { once: true });
  return {
    form,
    accepts(token?: string) {
      return pending.get(id) === entry && entry.claimed && token === result.claimToken;
    },
    close() {
      signal.removeEventListener("abort", release);
      release();
    },
  };
}

// No await between the live owner check and consumption. Even a lost
// transport response must never authorize another destination mutation.
export function claimChat(owner: ChatOwner, request: PrivateChatRequest) {
  const input = PrivateChatRequestSchema.parse(request);
  const entry = pending.get(key(owner, input.requestId, input.itemId));
  if (!entry || entry.signal.aborted || entry.claimed || owner.turnId !== input.turnId ||
      owner.threadId !== input.threadId || owner.runAttemptId !== input.runAttemptId ||
      entry.result.action !== input.action || entry.result.privateRef !== input.privateRef) return;
  entry.claimed = true;
  return PrivateChatResultSchema.parse(entry.result);
}
