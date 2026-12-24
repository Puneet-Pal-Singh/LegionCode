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

  async function record(event: ObservedDelegation) {
    const { reportedReply, ...incoming } = event;
    const { providerChildId } = incoming;
    const child = children.get(providerChildId);
    const prior = child?.evidence;
    const settled = prior && prior.status !== "unknown" && prior.status !== "working";
    const evidence = {
      ...prior,
      ...incoming,
      status: prior && (incoming.status === "unknown" || (settled && incoming.status === "working"))
        ? prior.status : incoming.status,
      reportedModel: incoming.reportedModel ?? prior?.reportedModel ?? null,
    };
    const replyIds = child?.replyIds ?? [];
    const reply = reportedReply && !replyIds.includes(reportedReply.id) ? reportedReply : undefined;
    if (!reply && prior && evidence.status === prior.status && evidence.reportedModel === prior.reportedModel &&
        evidence.reportedAgentPath === prior.reportedAgentPath &&
        evidence.reportedReasoningEffort === prior.reportedReasoningEffort) return;
    await emit(reply ? { ...evidence, reportedReply: reply } : evidence);
    children.set(providerChildId, { evidence, replyIds: reply ? [...replyIds.slice(-15), reply.id] : replyIds });
  }

  return {
    async observeChild(id: string, method: string, raw: unknown,
      status?: "completed" | "interrupted" | "failed") {
      const child = children.get(id);
      if (!child) return;
      if (status) return record({ ...child.evidence, status });
      if (method !== "item/completed") return;
      const message = childMessage.safeParse(raw);
      if (!message.success) return;
      const item = message.data.item;
      await record({
        ...child.evidence,
        reportedReply: {
          id: item.id,
          text: item.text.slice(0, 16_384),
          truncated: item.text.length > 16_384,
        },
      });
    },
    async identify(event: ObservedDelegation) {
      const id = event.providerChildId;
      if (!children.has(id) && children.size >= 4096) return;
      await record(event);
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
