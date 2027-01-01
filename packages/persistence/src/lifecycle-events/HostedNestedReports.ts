import {
  DelegationObservedEventSchema, MAX_NESTED_WORKERS, observedDelegationIdentityInput,
  type DelegationId, type ObservedDelegation,
} from "@repo/platform-protocol";
import type { SqlClient } from "../sql.js";

// Match the checkout launch receipt, including the immediate owner's turn.
// Evidence reviews have neither this namespace nor a workspace grant.
async function matchesLaunch(attempt: string, owner: string, generation: string, child: ObservedDelegation) {
  const prefix = "nested:" + owner + ":toolcall_" + generation + "_";
  const call = child.providerChildId;
  if (!call.startsWith(prefix) || !/^(?:0|[1-9][0-9]*)_spawn:1$/u.test(call.slice(prefix.length))) return false;
  const identity = observedDelegationIdentityInput("native", attempt, call);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return child.delegationId === "dlg_" + Array.from(new Uint8Array(digest),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

// The turn lock and direct checkpoint lock are held. Only starts and outcomes
// are relevant, bounded by the lifetime descendant limit across follow-ups.
export async function completedNestedReports(tx: SqlClient, turn: string, attempt: string,
    owner: string, generation: string, thread: string, providerChildId: string,
    grants: number): Promise<DelegationId[]> {
  if (grants <= 0 || grants > MAX_NESTED_WORKERS) return [];
  const limit = 2 + 2 * MAX_NESTED_WORKERS;
  const { rows } = await tx.query(`SELECT event_json FROM canonical_lifecycle_events
    WHERE turn_id=$1 AND run_attempt_id=$2 AND thread_id=$3 AND event_type='delegation.observed'
      AND ((event_json->'payload'->>'delegationId'=$4 AND event_json->'payload'->>'childTurnId'=$5)
        OR event_json->'payload'->>'parentDelegationId'=$4)
      AND (event_json->'payload'->'childTurnStarted'='true'::jsonb
        OR event_json->'payload'->>'status' IN ('completed','failed','interrupted'))
    ORDER BY sequence LIMIT $6`, [turn, attempt, thread, owner, generation, limit + 1]);
  if (rows.length > limit) return [];

  let started = false;
  let settled = false;
  const launches = new Map<DelegationId, string>();
  const terminal = new Set<DelegationId>();
  const completed: DelegationId[] = [];
  for (const row of rows) {
    const parsed = DelegationObservedEventSchema.safeParse(row.event_json);
    if (!parsed.success) return [];
    const { producer, payload: child, turnId, threadId, runAttemptId } = parsed.data;
    if (turnId !== turn || threadId !== thread || runAttemptId !== attempt ||
        producer.kind !== "runtime_kernel" || producer.id !== "runtime-kernel-native" ||
        child.provider !== "native" || child.reviewChild) return [];
    const id = child.delegationId;
    if (id === owner) {
      if (child.parentDelegationId || child.providerChildId !== providerChildId ||
          child.cloudTask !== "Private worker assignment" || settled) return [];
      if (child.childTurnStarted && !started) started = true;
      else if (started && child.status === "completed") settled = true;
      else return [];
      continue;
    }
    // A normal report commits before the owner's completed observation.
    // Deferred commits may see that observation already in the stream.
    if (!started || !child.cloudTask) continue;
    if (settled || child.parentDelegationId !== owner ||
        child.cloudTask !== "Private worker assignment" || child.childTurnId !== id + "_1") return [];
    if (child.childTurnStarted) {
      if (launches.has(id) || launches.size >= grants || !await matchesLaunch(attempt, owner, generation, child))
        return [];
      launches.set(id, child.providerChildId);
    } else {
      if (launches.get(id) !== child.providerChildId || terminal.has(id)) return [];
      terminal.add(id);
      if (child.status === "completed") completed.push(id);
    }
  }
  return completed;
}
