import { createHash } from "node:crypto";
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
  replyDigests: string[];
  waitDigest?: string;
  generation: number;
  seenTurns: Set<string>;
};

// Spawn acknowledgements and activity may arrive in either order. Only these
// identify a child. A result alone cannot establish its parent.
export function createCodexDelegationTracker(emit: (event: ObservedDelegation) => Promise<void>) {
  const children = new Map<string, Child>();
  type Result = { event: ObservedDelegation; generation: number; wait: boolean };
  const deferred = new Map<string, Result>();
  // A completion has no child turn ID. Pin each receiver at item/started,
  // retaining receipts so replaying a start cannot rebind an old wait.
  const waits = new Map<string, Map<string, number> | null>();
  function rememberWait(id: string, targets: Map<string, number> | null) {
    if (waits.size >= 4096) throw new Error("Codex wait limit exceeded");
    waits.set(id, targets);
  }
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
          if (known.seenTurns.has(next) &&
              (current.childTurnId !== next || current.status !== "unknown")) return;
        } else if ((current.childTurnId && current.childTurnId !== next) ||
            (!current.childTurnId && current.status !== "working" && current.status !== "unknown")) {
          // A late terminal also rules out a subsequent replay of its start.
          if (update.status) rememberTurn(known.seenTurns, next);
          return;
        }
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

  function rememberTurn(turns: Set<string>, id: string) {
    if (turns.size >= 4096 && !turns.has(id)) throw new Error("Codex child turn limit exceeded");
    turns.add(id);
  }

  async function record(event: ObservedDelegation, wait = false) {
    const { reportedReply: candidate, childTurnStarted, ...incoming } = event;
    let reportedReply = candidate;
    const { providerChildId } = incoming;
    const child = children.get(providerChildId);
    const prior = child?.evidence;
    // Identification snapshots can enrich a scoped turn, never settle it.
    // Only acceptResult binds parent outcomes to an assignment.
    const unscoped = prior?.childTurnId !== undefined && !incoming.childTurnId;
    const settled = prior && prior.status !== "unknown" && prior.status !== "working";
    const evidence = {
      ...prior,
      ...incoming,
      status: prior && !childTurnStarted && (incoming.status === "unknown" || settled || unscoped)
        ? prior.status : incoming.status,
      reportedModel: incoming.reportedModel ?? prior?.reportedModel ?? null,
    };
    const followup = childTurnStarted && prior?.childTurnId !== incoming.childTurnId &&
      (prior?.childTurnId || settled);
    let replyIds = followup ? [] : child?.replyIds ?? [];
    const replyDigests = followup ? [] : child?.replyDigests ?? [];
    let waitDigest = followup ? undefined : child?.waitDigest;
    // A wait can repeat a directly delivered message under a different ID.
    // Keep distinct native messages with identical text and separate IDs.
    const digest = reportedReply && createHash("sha256")
      .update(JSON.stringify([reportedReply.text, reportedReply.truncated])).digest("hex");
    if (!wait && child && reportedReply && digest && waitDigest === digest && !replyIds.includes(reportedReply.id)) {
      // Pair a wait snapshot with at most one native item. Its own replay
      // still needs to be suppressed after the snapshot has been consumed.
      replyIds = [...replyIds.slice(-255), reportedReply.id];
      child.replyIds = replyIds;
      child.waitDigest = undefined;
      waitDigest = undefined;
      reportedReply = undefined;
    }
    const duplicate = wait && digest && replyDigests.includes(digest);
    const reply = !duplicate && reportedReply && !replyIds.includes(reportedReply.id) ? reportedReply : undefined;
    if (!reply && prior && evidence.childTurnId === prior.childTurnId &&
        evidence.reportedAgentNickname === prior.reportedAgentNickname &&
        evidence.reportedAgentRole === prior.reportedAgentRole &&
        evidence.status === prior.status && evidence.reportedModel === prior.reportedModel &&
        evidence.title === prior.title && evidence.reportedAgentPath === prior.reportedAgentPath &&
        evidence.reportedReasoningEffort === prior.reportedReasoningEffort) return;
    const seenTurns = child?.seenTurns ?? new Set<string>();
    if (evidence.childTurnId) rememberTurn(seenTurns, evidence.childTurnId);
    await emit({ ...evidence, ...(childTurnStarted ? { childTurnStarted } : {}),
      ...(reply ? { reportedReply: reply } : {}) });
    children.set(providerChildId, {
      evidence, seenTurns,
      generation: (child?.generation ?? 0) + (followup ? 1 : 0),
      waitDigest: wait && reply ? digest : waitDigest,
      replyDigests: reply && digest ? [...replyDigests.slice(-255), digest] : replyDigests,
      replyIds: reply ? [...replyIds.slice(-255), reply.id] : replyIds,
    });
  }

  async function acceptResult(result: Result) {
    const { event, generation, wait } = result;
    const id = event.providerChildId;
    const child = children.get(id);
    if (!child) {
      const prior = deferred.get(id);
      if (prior) {
        if ((prior.event.status === "working" && event.status !== "working") ||
            (prior.event.status === event.status && !prior.event.reportedReply && event.reportedReply))
          deferred.set(id, result);
        return;
      }
      if (deferred.size >= 256) {
        // A provisional snapshot is replaceable. Never evict a terminal
        // or acknowledge one we cannot retain until lineage is verified.
        if (event.status === "working") return;
        const provisional = Array.from(deferred).find(([, item]) => item.event.status === "working");
        if (!provisional) throw new Error("Codex deferred terminal limit exceeded");
        deferred.delete(provisional[0]);
      }
      deferred.set(id, result);
      return;
    }
    const { status, childTurnId } = child.evidence;
    if (generation !== child.generation ||
        (status !== "working" && status !== "unknown" && status !== event.status)) return;
    await record({ ...event, childTurnId }, wait);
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
      if (result) await acceptResult(result);
      // A spawn snapshot belongs to the original assignment. An early
      // start or message may already have scoped it, and an early terminal
      // or follow-up must still win over the snapshot.
      if (event.status !== "unknown") {
        await acceptResult({ event, generation: 0, wait: false });
      }
    },
    observeResult(event: ObservedDelegation) {
      // Unscoped activity cannot establish which follow-up completed.
      return acceptResult({ event, generation: 0, wait: false });
    },
    beginWait(id: string, receivers: string[]) {
      if (waits.has(id)) return;
      rememberWait(id, new Map(receivers.map(receiver =>
        [receiver, children.get(receiver)?.generation ?? 0])));
    },
    async finishWait(id: string, events: ObservedDelegation[]) {
      const targets = waits.get(id);
      // Without a start, only the original assignment is unambiguous.
      if (targets === undefined) rememberWait(id, null);
      for (const event of events) {
        // Codex may report other agents or omit the receiver list. Only
        // a pinned receiver can settle a follow-up. Other states require
        // verified lineage and are confined to the initial assignment.
        const pinned = targets?.get(event.providerChildId);
        if (targets && pinned === undefined && !children.has(event.providerChildId)) continue;
        await acceptResult({ event, generation: pinned ?? 0, wait: true });
      }
    },
  };
}
