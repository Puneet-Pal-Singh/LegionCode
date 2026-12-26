import { z } from "zod";
import type { ObservedDelegation } from "@repo/platform-protocol";

const childMessage = z.object({
  item: z.object({
    type: z.literal("agentMessage"),
    id: z.string().min(1).max(256),
    text: z.string().trim().min(1),
  }),
});

type ChildUpdate = Partial<Pick<ObservedDelegation,
  "status" | "reportedReply" | "reportedModel" | "reportedAgentPath" | "reportedReasoningEffort"
>>;
const maxDeferredUpdates = 256;
const replyIdLimit = 256;

type Child = {
  evidence: Omit<ObservedDelegation, "reportedReply">;
  replyIds: string[];
};

// Spawn acknowledgements and activity may arrive in either order. Only these
// identify a child. A result alone cannot establish its parent.
export function createCodexDelegationTracker(emit: (event: ObservedDelegation) => Promise<void>) {
  const children = new Map<string, Child>();
  const deferred = new Map<string, ChildUpdate[]>();
  let deferredCount = 0;

  // The driver serializes a single parent attempt. Retain only validated child
  // evidence until a parent notification establishes the relationship.
  async function update(id: string, change: ChildUpdate) {
    const child = children.get(id);
    if (child) return record({ ...child.evidence, ...change });

    const pending = deferred.get(id) ?? [];
    const reply = change.reportedReply;
    if (reply && pending.some(item => item.reportedReply?.id === reply.id)) {
      if (!change.status) return;
      change = { ...change, reportedReply: undefined };
    }
    if (!change.reportedReply && pending.some(item =>
      item.status === change.status && item.reportedModel === change.reportedModel &&
      item.reportedAgentPath === change.reportedAgentPath &&
      item.reportedReasoningEffort === change.reportedReasoningEffort)) return;
    if (deferredCount >= maxDeferredUpdates) throw new Error("Codex pending child event limit exceeded");
    pending.push(change);
    deferred.set(id, pending);
    deferredCount++;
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
        evidence.reportedAgentPath === prior.reportedAgentPath &&
        evidence.reportedReasoningEffort === prior.reportedReasoningEffort) return;
    await emit(reply ? { ...evidence, reportedReply: reply } : evidence);
    children.set(providerChildId, { evidence, replyIds: reply ? [...replyIds.slice(1 - replyIdLimit), reply.id] : replyIds });
  }

  return {
    async observeChild(id: string, method: string, raw: unknown,
      status?: "completed" | "interrupted" | "failed") {
      if (!id || id.length > 256) return;
      if (status) return update(id, { status });
      if (method !== "item/completed") return;
      const message = childMessage.safeParse(raw);
      if (!message.success) return;
      const item = message.data.item;
      await update(id, {
        reportedReply: {
          id: item.id,
          text: item.text.slice(0, 16_384),
          truncated: item.text.length > 16_384,
        },
      });
    },
    async identify(event: ObservedDelegation) {
      const id = event.providerChildId;
      if (!children.has(id) && children.size >= 4096) throw new Error("Codex child limit exceeded");
      await record(event);
      const pending = deferred.get(id);
      if (!pending) return;
      deferred.delete(id);
      deferredCount -= pending.length;
      for (const change of pending) await update(id, change);
    },
    async observeResult(event: ObservedDelegation) {
      const { providerChildId, status, reportedReply, reportedModel, reportedAgentPath, reportedReasoningEffort } = event;
      await update(providerChildId, {
        status, reportedReply, reportedModel,
        ...(reportedAgentPath && { reportedAgentPath }),
        ...(reportedReasoningEffort && { reportedReasoningEffort }),
      });
    },
  };
}
