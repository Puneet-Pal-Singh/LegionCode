import { z } from "zod";
import type { JsonRecord, ObservedDelegation } from "@repo/platform-protocol";
import type { WorkerMessageInput } from "../tools/NativeAgentTool.js";
import { workerMessageId, type WorkerMailbox } from "./WorkerMailbox.js";

// An idle recipient has no live reply route. Only a new message or
// question can be addressed to the next authorized generation.
export const idleMessage = z.object({
  id: z.string().regex(/^toolcall_[a-f0-9]{64}$/u),
  kind: z.enum(["message", "question"]),
  message: z.string().trim().min(1).max(2048),
}).strict();
export type IdleMessage = z.infer<typeof idleMessage>;
export type IdleHeader = Pick<IdleMessage, "id" | "kind">;

export async function prepareIdle(attempt: string, callId: string, input: WorkerMessageInput): Promise<IdleMessage> {
  if (input.reply_to || input.kind === "answer") throw new Error("Expired worker reply route");
  return idleMessage.parse({ id: await workerMessageId("root", attempt, callId),
    kind: input.kind ?? "message", message: input.message });
}

export function idleQuestion(entry: IdleHeader) {
  return entry.kind === "question" ? "q_" + entry.id.slice("toolcall_".length) : undefined;
}

export function idleQuestions(recipient: string, entries: readonly IdleHeader[]): JsonRecord[] {
  return entries.flatMap(entry => entry.kind === "question" ? [{
    question_id: idleQuestion(entry)!, sender: "root", recipient, state: "queued", recipient_turn: "next",
  }] : []);
}

export function idleReceipt(target: string, entry: IdleHeader): JsonRecord {
  const question_id = idleQuestion(entry);
  return { queued: true, idle: true, target, message_id: entry.id, ...(question_id ? { question_id } : {}) };
}

export const queuedAssignment = "Process the private parent updates in order within the existing assignment and permissions.";

// Called only after claiming the successor. Abort before provider dispatch
// on any failed handoff, including a partially admitted batch.
export async function deliverIdle(mailbox: WorkerMailbox, id: ObservedDelegation["delegationId"], turn: string,
  entries: readonly IdleMessage[], current: () => boolean, local?: Parameters<WorkerMailbox["sendFromRoot"]>[5],
  onTransferred?: () => void) {
  for (const entry of entries) {
    const result = await mailbox.sendFromRoot(id, turn, entry.id,
      { target: id, message: entry.message, kind: entry.kind }, current, local, undefined,
      { id: entry.id, questionId: idleQuestion(entry) });
    if (!current() || !result.queued || result.message_id !== entry.id)
      throw new Error("Private worker inbox transfer unconfirmed");
    onTransferred?.();
  }
}
