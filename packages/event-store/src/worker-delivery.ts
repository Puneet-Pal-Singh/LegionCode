import { DelegationIdSchema, MAX_NESTED_WORKERS } from "@repo/platform-protocol";
import { z } from "zod";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

export const WorkerParentSchema = LocalTurnArtifactScopeSchema;
const key = z.string().min(1).max(512);
const Recipient = z.object({ workerId: DelegationIdSchema, childTurnId: key }).strict();
const Message = z.object({
  workerId: DelegationIdSchema, childTurnId: key, messageId: key,
  truncated: z.boolean().optional(),
  kind: z.enum(["progress", "result", "inbox"]), content: z.string().min(1).max(16384),
}).strict();
const Entry = Message.extend({
  state: z.enum(["retained", "staged", "pending", "claimed", "dispatched", "accepted", "retryable", "uncertain", "cancelled"]),
  // Private, verified child identities on the direct final. Never part of
  // a delivery command or provider message, even on a recovered claim.
  nestedReports: z.array(DelegationIdSchema).max(MAX_NESTED_WORKERS).optional(),
  claim: key.optional(),
  priorClaims: z.array(key).max(32).optional(),
});
const Journal = z.array(Entry).max(128);
const Command = z.discriminatedUnion("type", [
  // Retention alone grants no root delivery. Hosted persistence may stage
  // this same entry with its verified direct owner's final.
  z.object({ type: z.literal("retain"), message: Message.extend({
    kind: z.literal("result"), messageId: z.literal("final"),
  }) }).strict(),
  z.object({ type: z.literal("enqueue"), message: Message, existingOnly: z.boolean().optional(),
    stageReport: z.literal(true).optional() }).strict(),
  // Trusted provider acknowledgement, scoped to the exact dispatched batch.
  z.object({ type: z.literal("reconcile"), claim: key, receipt: z.array(Recipient.extend({
    kind: Message.shape.kind, messageId: key,
  })).min(1).max(32) }).strict(),
  z.object({ type: z.literal("claim"), claim: key, recipient: Recipient.optional() }).strict(),
  z.object({ type: z.literal("closeInbox"), recipient: Recipient }).strict(),
  z.object({ type: z.literal("refuseInbox"), recipient: Recipient, claim: key }).strict(),
  ...(["dispatch", "accept", "release", "uncertain"] as const).map(type =>
    z.object({ type: z.literal(type), claim: key }).strict()),
]);
export type DeliveryCommand = z.infer<typeof Command>;
type DeliveryMessage = z.infer<typeof Message> & { disposition?: "cancelled" | "uncertain" };
export type WorkerDelivery = (command: DeliveryCommand) => Promise<readonly DeliveryMessage[]>;
export type WorkerDeliveryStore = (parent: z.infer<typeof WorkerParentSchema>, command: DeliveryCommand) => ReturnType<WorkerDelivery>;

// Called under the same writer lock as terminal settlement. A replacement
// claim fences an abandoned claimant, but can never reclaim a dispatched batch.
export function transitionWorkerDelivery(saved: unknown, input: DeliveryCommand | null) {
  const entries = Journal.parse(saved);
  const messages: DeliveryMessage[] = [];
  const result = { entries, messages, canComplete: !input && entries.every(entry =>
    entry.state === "accepted" || entry.state === "retained" || (entry.kind === "inbox" && entry.state === "cancelled")) };
  if (!input) {
    for (const entry of entries) {
      if (entry.state === "accepted" || entry.state === "retained") continue;
      entry.state = entry.state === "dispatched" || entry.state === "uncertain" ? "uncertain" : "cancelled";
    }
    return result;
  }
  const command = Command.parse(input);
  if (command.type === "enqueue" || command.type === "retain") {
    const m = command.message;
    const stage = command.type === "enqueue" && command.stageReport;
    if (stage && (m.kind !== "result" || m.messageId !== "final" || m.content.length > 4096 ||
        !m.childTurnId.startsWith(m.workerId + "_") ||
        !/^[1-9]\d*$/u.test(m.childTurnId.slice(m.workerId.length + 1))))
      throw new Error("Invalid worker report");
    const prior = entries.find(e => (e.kind === "inbox") === (m.kind === "inbox") &&
      e.workerId === m.workerId && e.childTurnId === m.childTurnId && e.messageId === m.messageId);
    if (prior) {
      if (prior.state === "cancelled" || prior.state === "uncertain") throw new Error("Delivery not confirmed");
      // A retry of the original retain can arrive after promotion or even
      // acceptance. It must neither enqueue again nor reset a claim.
      const retained = prior.state === "retained" || (prior.kind === "result" &&
        prior.messageId === "final" && prior.childTurnId === prior.workerId + "_1" &&
        entries.some(owner => owner.kind === "result" && owner.messageId === "final" &&
          owner.nestedReports?.includes(prior.workerId)));
      if (prior.kind !== m.kind || prior.content !== m.content ||
          prior.truncated !== m.truncated || retained !== (command.type === "retain")) throw new Error("Conflicting worker delivery identity");
      return result;
    }
    if (command.type === "retain") {
      if (entries.length >= 112) throw new Error("Worker report capacity exhausted");
      entries.push({ ...m, state: "retained" });
      return result;
    }
    if (command.existingOnly) throw new Error("Worker inbox sealed");
    // Persist the private body once. Only a root claim can move staged
    // reports into a provider batch. Retained reports stay out until staged.
    if (stage) {
      if (entries.length >= 128) throw new Error("Worker report capacity exhausted");
      entries.push({ ...m, state: "staged" });
      messages.push(m);
      return result;
    }
    const outstanding = entries.filter(e => e.state !== "accepted" && e.state !== "cancelled" && e.state !== "retained");
    if (entries.length >= (m.kind === "result" ? 128 : 96) ||
        (m.kind === "progress" && outstanding.filter(e => e.kind === "progress").length >= 8) ||
        (m.kind === "inbox" && (outstanding.filter(e => e.kind === "inbox").length >= 16 ||
          outstanding.filter(e => e.kind === "inbox" && e.workerId === m.workerId && e.childTurnId === m.childTurnId).length >= 4)) ||
        outstanding.length >= 32) throw new Error("Worker delivery capacity exhausted");
    entries.push({ ...m, state: "pending" });
    messages.push(m);
    return result;
  }
  if (command.type === "claim" || command.type === "closeInbox") {
    const { recipient } = command;
    const scoped = entries.filter(e => recipient
      ? e.kind === "inbox" && e.workerId === recipient.workerId && e.childTurnId === recipient.childTurnId
      : e.kind !== "inbox");
    if (command.type === "closeInbox") {
      for (const entry of scoped) {
        if (entry.state === "accepted") continue;
        entry.state = entry.state === "dispatched" || entry.state === "uncertain" ? "uncertain" : "cancelled";
        messages.push({ workerId: entry.workerId, childTurnId: entry.childTurnId, disposition: entry.state,
          messageId: entry.messageId, kind: entry.kind, content: entry.content });
      }
      return result;
    }
    if (entries.some(e => e.claim === command.claim || e.priorClaims?.includes(command.claim))) throw new Error("Worker claim already used");
    if (scoped.some(e => ["uncertain", "dispatched", "cancelled"].includes(e.state)))
      throw new Error("Worker delivery requires reconciliation");
    let available = 32 - entries.filter(e =>
      !["accepted", "cancelled", "retained", "staged"].includes(e.state)).length;
    for (const entry of scoped) {
      if (entry.state === "accepted" || entry.state === "retained") continue;
      if (entry.state === "staged" && available-- <= 0) continue;
      // A superseded or released claimant must never regain authority over
      // a later request by replaying its old dispatch callback.
      if (entry.claim) {
        if ((entry.priorClaims?.length ?? 0) >= 32) throw new Error("Worker delivery retry limit reached");
        (entry.priorClaims ??= []).push(entry.claim);
      }
      entry.state = "claimed";
      entry.claim = command.claim;
      messages.push(Message.parse({ workerId: entry.workerId, childTurnId: entry.childTurnId,
        messageId: entry.messageId, kind: entry.kind, content: entry.content,
        ...(entry.truncated !== undefined ? { truncated: entry.truncated } : {}) }));
    }
    return result;
  }
  const expected = command.type === "dispatch" || command.type === "release" ? "claimed" : "dispatched";
  const batch = entries.filter(e => e.claim === command.claim);
  if (command.type === "reconcile") {
    if (batch.length !== command.receipt.length || batch.some((entry, index) => {
      const item = command.receipt[index]!;
      return entry.workerId !== item.workerId || entry.childTurnId !== item.childTurnId ||
        entry.kind !== item.kind || entry.messageId !== item.messageId ||
        !["dispatched", "uncertain", "accepted"].includes(entry.state);
    })) throw new Error("Worker receipt does not match dispatch");
    for (const entry of batch) entry.state = "accepted";
    return result;
  }
  if (!batch.length || batch.some(e => e.state !== expected)) throw new Error("Stale worker delivery claim");
  if (command.type === "refuseInbox") {
    const { workerId, childTurnId } = command.recipient;
    if (batch.some(e => e.kind !== "inbox" || e.workerId !== workerId || e.childTurnId !== childTurnId))
      throw new Error("Worker refusal does not match inbox");
    for (const entry of batch) entry.state = "cancelled";
    return result;
  }
  for (const entry of batch) {
    entry.state = command.type === "dispatch" ? "dispatched" : command.type === "release" ? "retryable" :
      command.type === "accept" ? "accepted" : "uncertain";
  }
  return result;
}
