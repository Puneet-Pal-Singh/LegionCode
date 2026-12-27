import { z } from "zod";
import { ObservedDelegationSchema, type ObservedDelegation } from "@repo/platform-protocol";

const turnId = ObservedDelegationSchema.innerType().shape.childTurnId.unwrap();
const childStart = z.object({
  threadId: z.string().min(1).max(256),
  turn: z.object({ id: turnId, status: z.literal("inProgress") }),
});
const childTerminal = z.object({ turn: z.object({ id: turnId }) });
const childMessage = z.object({
  turnId,
  item: z.object({
    type: z.literal("agentMessage"),
    id: z.string().min(1).max(256),
    text: z.string().trim().min(1),
  }),
});

type Child = {
  evidence: Omit<ObservedDelegation, "reportedReply">;
  replyIds: string[];
  lastWaitReply?: ObservedDelegation["reportedReply"];
  seenTurns: Set<string>;
};

// Spawn acknowledgements and activity may arrive in either order. Only these
// identify a child. A result alone cannot establish its parent.
export function createCodexDelegationTracker(emit: (event: ObservedDelegation) => Promise<void>) {
  const children = new Map<string, Child>();
  const deferred = new Map<string, ObservedDelegation>();
  type EarlyUpdate = Pick<ObservedDelegation, "reportedReply" | "reportedAgentNickname" |
    "reportedAgentRole" | "childTurnId" | "childTurnStarted"> & { status?: ObservedDelegation["status"] };
  // Native notifications may precede the spawn acknowledgement. Retain only
  // bounded display data for this driver, never publish an unbound thread.
  const pending = new Map<string, EarlyUpdate[]>();
  async function updateChild(id: string, update: EarlyUpdate) {
    const known = children.get(id);
    if (known) {
      const current = known.evidence;
      const next = update.childTurnId;
      if (next) {
        if (update.childTurnStarted) {
          if (known.seenTurns.has(next)) return;
        } else if ((current.childTurnId && current.childTurnId !== next) ||
            (!current.childTurnId && current.status !== "working" && current.status !== "unknown")) {
          // A late terminal also rules out a subsequent replay of its start.
          if (update.status) known.seenTurns.add(next);
          return;
        }
        known.seenTurns.add(next);
      }
      return record({ ...current, ...update });
    }
    if (id.length > 256 || !id) return;
    const updates = pending.get(id) ?? [];
    if (!updates.length && pending.size >= 32) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    if (updates.length >= 8) {
      const index = updates.findIndex(item => item.reportedReply);
      if (index < 0) return;
      updates.splice(index, 1);
    }
    updates.push(update);
    pending.set(id, updates);
  }

  async function record(event: ObservedDelegation) {
    const { reportedReply, childTurnStarted, ...incoming } = event;
    const { providerChildId } = incoming;
    const child = children.get(providerChildId);
    const prior = child?.evidence;
    // Parent wait/spawn/activity snapshots carry no child turn identity.
    // They may enrich labels but cannot settle or supply a scoped reply.
    const unscoped = prior?.childTurnId !== undefined && !incoming.childTurnId;
    const settled = prior && prior.status !== "unknown" && prior.status !== "working";
    const evidence = {
      ...prior,
      ...incoming,
      status: prior && !childTurnStarted && (incoming.status === "unknown" || settled || unscoped)
        ? prior.status : incoming.status,
      reportedModel: incoming.reportedModel ?? prior?.reportedModel ?? null,
    };
    const replyIds = childTurnStarted ? [] : child?.replyIds ?? [];
    // A new wait call has a fresh item ID even when it returns the same
    // terminal snapshot. Scoped child messages retain their own item IDs.
    const lastWaitReply = childTurnStarted ? undefined : child?.lastWaitReply;
    const repeatedWait = !incoming.childTurnId && lastWaitReply && reportedReply &&
      lastWaitReply.text === reportedReply.text && lastWaitReply.truncated === reportedReply.truncated;
    const reply = !unscoped && !repeatedWait && reportedReply && !replyIds.includes(reportedReply.id) ? reportedReply : undefined;
    if (!reply && prior && evidence.childTurnId === prior.childTurnId &&
        evidence.reportedAgentNickname === prior.reportedAgentNickname &&
        evidence.reportedAgentRole === prior.reportedAgentRole &&
        evidence.status === prior.status && evidence.reportedModel === prior.reportedModel &&
        evidence.title === prior.title && evidence.reportedAgentPath === prior.reportedAgentPath &&
        evidence.reportedReasoningEffort === prior.reportedReasoningEffort) return;
    await emit({ ...evidence, ...(childTurnStarted ? { childTurnStarted } : {}),
      ...(reply ? { reportedReply: reply } : {}) });
    children.set(providerChildId, { evidence, seenTurns: child?.seenTurns ?? new Set(),
      lastWaitReply: !incoming.childTurnId && reply ? reply : lastWaitReply,
      replyIds: reply ? [...replyIds.slice(-255), reply.id] : replyIds });
  }

  return {
    observeLabels(id: string, labels: Pick<ObservedDelegation, "reportedAgentNickname" | "reportedAgentRole">) {
      return updateChild(id, labels);
    },
    async observeStart(raw: unknown, parentId: string) {
      const start = childStart.safeParse(raw);
      if (!start.success || start.data.threadId === parentId) return;
      await updateChild(start.data.threadId, {
        childTurnId: start.data.turn.id, childTurnStarted: true, status: "working",
      });
    },
    async observeChild(id: string, method: string, raw: unknown,
      status?: "completed" | "interrupted" | "failed") {
      if (status) {
        const terminal = childTerminal.safeParse(raw);
        if (terminal.success) await updateChild(id, { childTurnId: terminal.data.turn.id, status });
        return;
      }
      if (method !== "item/completed") return;
      const message = childMessage.safeParse(raw);
      if (!message.success) return;
      const item = message.data.item;
      await updateChild(id, {
        childTurnId: message.data.turnId,
        reportedReply: {
          id: item.id,
          text: item.text.slice(0, 16_384).replace(/[\uD800-\uDBFF]$/u, ""),
          truncated: item.text.length > 16_384,
        },
      });
    },
    async identify(event: ObservedDelegation) {
      const id = event.providerChildId;
      if (!children.has(id) && children.size >= 4096) throw new Error("Codex child limit exceeded");
      const early = pending.get(id);
      // Only explicit lifecycle frames supersede the spawn snapshot. An
      // early message supplies a turn identity but says nothing about status.
      const firstTurn = early?.find(update => update.childTurnId);
      if (early?.some(update => update.status)) {
        await record({ ...event, status: "unknown" });
      } else if (firstTurn) {
        await record({ ...event, childTurnId: firstTurn.childTurnId });
      } else {
        await record(event);
      }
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
