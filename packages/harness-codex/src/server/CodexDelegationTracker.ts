import { z } from "zod";
import type { ObservedDelegation } from "@repo/platform-protocol";

const childMessage = z.object({
  item: z.object({
    type: z.literal("agentMessage"),
    id: z.string().min(1).max(256),
    text: z.string().trim().min(1),
  }),
});

type Child = {
  evidence: Omit<ObservedDelegation, "reportedReply">;
  replyIds: string[];
};

// Spawn acknowledgements and activity may arrive in either order. Only these
// identify a child. A result alone cannot establish its parent.
export function createCodexDelegationTracker(emit: (event: ObservedDelegation) => Promise<void>) {
  const children = new Map<string, Child>();
  const deferred = new Map<string, ObservedDelegation>();
  type EarlyUpdate = Pick<ObservedDelegation, "reportedReply"> & { status?: "completed" | "interrupted" | "failed" };
  // Native notifications may precede the spawn acknowledgement. Retain only
  // bounded display data for this driver, never publish an unbound thread.
  const pending = new Map<string, EarlyUpdate[]>();
  async function updateChild(id: string, update: EarlyUpdate) {
    const known = children.get(id);
    if (known) return record({ ...known.evidence, ...update });
    if (id.length > 256 || !id) return;
    const updates = pending.get(id) ?? [];
    if (!updates.length && pending.size >= 32) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    if (updates.length >= 4) updates.shift();
    updates.push(update);
    pending.set(id, updates);
  }

  async function record(event: ObservedDelegation) {
    const { reportedReply, ...incoming } = event;
    const { providerChildId } = incoming;
    const child = children.get(providerChildId);
    const prior = child?.evidence;
    const settled = prior && prior.status !== "unknown" && prior.status !== "working";
    const evidence = {
      ...prior,
      ...incoming,
      status: prior && (incoming.status === "unknown" || settled)
        ? prior.status : incoming.status,
      reportedModel: incoming.reportedModel ?? prior?.reportedModel ?? null,
    };
    const replyIds = child?.replyIds ?? [];
    const reply = reportedReply && !replyIds.includes(reportedReply.id) ? reportedReply : undefined;
    if (!reply && prior && evidence.status === prior.status && evidence.reportedModel === prior.reportedModel &&
        evidence.title === prior.title && evidence.reportedAgentPath === prior.reportedAgentPath &&
        evidence.reportedReasoningEffort === prior.reportedReasoningEffort) return;
    await emit(reply ? { ...evidence, reportedReply: reply } : evidence);
    children.set(providerChildId, { evidence, replyIds: reply ? [...replyIds.slice(-15), reply.id] : replyIds });
  }

  return {
    async observeChild(id: string, method: string, raw: unknown,
      status?: "completed" | "interrupted" | "failed") {
      if (status) return updateChild(id, { status });
      if (method !== "item/completed") return;
      const message = childMessage.safeParse(raw);
      if (!message.success) return;
      const item = message.data.item;
      await updateChild(id, {
        reportedReply: {
          id: item.id,
          text: item.text.slice(0, 16_384).replace(/[\uD800-\uDBFF]$/u, ""),
          truncated: item.text.length > 16_384,
        },
      });
    },
    async identify(event: ObservedDelegation) {
      const id = event.providerChildId;
      if (!children.has(id) && children.size >= 4096) return;
      await record(event);
      const early = pending.get(id);
      pending.delete(id);
      if (early) for (const update of early) await updateChild(id, update);
      const result = deferred.get(id);
      deferred.delete(id);
      if (result && (event.status === "working" || event.status === "unknown" || event.status === result.status))
        await record(result);
    },
    async observeResult(event: ObservedDelegation) {
      const id = event.providerChildId;
      if (children.has(id)) await record(event);
      else if (deferred.size < 256 || deferred.has(id)) {
        if (!deferred.get(id)?.reportedReply || event.reportedReply) deferred.set(id, event);
      }
    },
  };
}
