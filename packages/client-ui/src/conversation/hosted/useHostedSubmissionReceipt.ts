import { useEffect, useMemo, useState } from "react";
import {
  hasSubmissionReceipt, retireSubmissionIntent, watchPendingSubmission,
  type ConversationMessage, type ConversationScope, type SubmissionAttempt, type SubmissionOutcome,
} from "@legioncode/sdk";
import { RunAttemptIdSchema, RunIdSchema, ThreadIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

const markerSchema = z.object({
  clientMessageId: z.string().min(1).max(200),
  runId: RunIdSchema,
  scope: z.object({
    threadId: ThreadIdSchema, turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema,
  }).strict().nullable(),
  state: z.enum(["preparing", "confirming", "stopped"]),
}).strict();

type Marker = z.infer<typeof markerSchema>;

// A tab may reload between reservation and a lost acknowledgement. Retain only
// opaque identifiers, never prompts, images, provider selection or transport data.
// This marker is never used to authorize a request or to start work.
function receiptSlot(owner: string | null, sessionId: string) {
  const key = JSON.stringify(["legioncode.hosted.receipt", owner, sessionId]);
  let currentAttemptId: string | null = null;
  const read = (): Marker | null => {
    if (!owner || !sessionId) return null;
    try {
      const raw = window.sessionStorage.getItem(key);
      return raw ? markerSchema.parse(JSON.parse(raw)) : null;
    } catch { return null; }
  };
  const remove = (id: string) => {
    if (read()?.clientMessageId !== id) return;
    try { window.sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
  };
  const remember = (attempt: SubmissionAttempt, scope: ConversationScope | null, stopped = false) => {
    if (!owner || attempt.sessionId !== sessionId) return;
    currentAttemptId = attempt.clientMessageId;
    const marker = {
      clientMessageId: attempt.clientMessageId, runId: attempt.originalRunId,
      scope: scope ? { threadId: scope.threadId, turnId: scope.turnId, runAttemptId: scope.runAttemptId } : null,
      state: stopped ? "stopped" : scope ? "confirming" : "preparing",
    };
    try { window.sessionStorage.setItem(key, JSON.stringify(marker)); }
    catch { /* Restricted storage keeps the SDK's in-memory receipt only. */ }
  };
  const settle = (attempt: SubmissionAttempt | null, outcome: SubmissionOutcome) => {
    if (!attempt || read()?.clientMessageId !== attempt.clientMessageId) return;
    if (outcome.status === "accepted" || (outcome.status === "cancelled" && outcome.admission === "accepted")) {
      remove(attempt.clientMessageId);
    } else if (!attempt.hadPriorDispatch && !attempt.dispatched) {
      remember(attempt, attempt.scope, true);
    }
  };
  return { read, remove, remember, settle, hasStarted: () => currentAttemptId !== null };
}

/** Read only a previous mount's send. The current composer owns new sends. */
export function useHostedSubmissionReceipt(owner: string | null, sessionId: string, messages: readonly ConversationMessage[]) {
  const slot = useMemo(() => receiptSlot(owner, sessionId), [owner, sessionId]);
  const [restored, setRestored] = useState<{ slot: typeof slot; marker: Marker | null }>();
  useEffect(() => {
    let active = true;
    const restore = () => { if (active) setRestored({ slot, marker: slot.read() }); };
    const unsubscribe = watchPendingSubmission(sessionId, restore);
    if (!unsubscribe) restore();
    return () => { active = false; unsubscribe?.(); };
  }, [sessionId, slot]);
  const marker = restored?.slot === slot && !slot.hasStarted() ? restored.marker : null;
  const found = Boolean(marker?.scope && hasSubmissionReceipt(messages, marker.clientMessageId, marker.scope));
  useEffect(() => {
    if (!found || !marker) return;
    slot.remove(marker.clientMessageId);
    retireSubmissionIntent(sessionId, marker.clientMessageId);
    setRestored(undefined);
  }, [found, marker, sessionId, slot]);
  const notice = !marker || found ? null
    : marker.state !== "stopped"
      ? "Delivery is still unconfirmed. Refresh saved history before sending another message."
      : "The previous message stopped before sending. No work was started for that message.";
  return { slot, notice, noticeDraftId: notice && marker?.state === "confirming" ? marker.clientMessageId : null };
}
