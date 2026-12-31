import { z } from "zod";
import { ItemIdSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema } from "./ids.js";

const scope = z.object({
  review: z.literal("chat"),
  threadId: ThreadIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  requestId: z.string().min(1).max(160),
  itemId: ItemIdSchema,
  privateRef: z.string().uuid(),
}).strict();

export const PrivateChatRequestSchema = scope.extend({
  action: z.enum(["send_message_to_chat", "start_child_chats"]),
});
export type PrivateChatRequest = z.infer<typeof PrivateChatRequestSchema>;

const claimed = scope.extend({ claimToken: z.string().uuid() });
export const PrivateChatResultSchema = z.discriminatedUnion("action", [
  claimed.extend({ action: z.literal("send_message_to_chat"), message: z.string().trim().min(1).max(2000) }),
  claimed.extend({ action: z.literal("start_child_chats") }),
]);
export type PrivateChatResult = z.infer<typeof PrivateChatResultSchema>;
