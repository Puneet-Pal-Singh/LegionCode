import { WorkerBudgetBalanceSchema, type DelegationId } from "@repo/platform-protocol";
import { z } from "zod";
import { claimedBalance } from "./HostedWorkerQuota.js";
import { completedNestedReports } from "./HostedNestedReports.js";
import type { SqlClient } from "../sql.js";

export const history = z.array(z.object({
  role: z.enum(["user", "assistant"]), content: z.string().min(1).max(65536),
}).strict()).max(64);

// Only a running generation can have this private, unpaired tail. It grants
// no continuation rights and terminal cleanup discards it without a report.
export const pendingCheckpoint = z.object({
  assignment: z.string().min(1).max(65536),
  remaining: WorkerBudgetBalanceSchema,
  state: z.enum(["non_resumable", "checkout_required", "ready"]),
}).strict();

// Both the original publication and a deferred nested retain must still
// belong to this exact admitted execution and worker generation.
export const reportOwnerScope = `FROM hosted_workers w
    JOIN canonical_turn_admissions a ON a.turn_id=w.turn_id AND a.run_attempt_id=w.attempt_id
      AND a.execution_claim_id=w.claim_id AND a.session_id=w.session_id
      AND a.thread_id=w.thread_id AND a.workspace_id=w.workspace_id
    JOIN sessions s ON s.id=a.session_id AND s.user_id::text=w.user_id AND s.thread_id=w.thread_id
      AND s.workspace_id::text=w.workspace_id AND s.current_turn_id=a.turn_id AND s.active_run_id=a.run_id
    WHERE w.turn_id=$1 AND w.attempt_id=$2 AND w.worker_id=$3
      AND w.worker_id || '_' || w.generation=$4 AND a.execution_state='running' AND a.admission_state='admitted'`;

// Called inside the journal transaction, including on deferred delivery.
// A duplicate receipt or a nested result cannot advance a generation twice.
export async function commitWorkerReport(tx: SqlClient, turn: string, attempt: string,
  message: { workerId: string; childTurnId: string; content: string }): Promise<DelegationId[]> {
  const { workerId, childTurnId, content } = message;
  const args = [turn, attempt, workerId, childTurnId];
  const { rows } = await tx.query(`SELECT w.checkpoint, w.generation, w.remaining,
      w.thread_id, w.identity_json->>'providerChildId' AS provider_child_id ${reportOwnerScope} AND w.state='running' FOR UPDATE OF w`, args);
  if (!rows.length) {
    // Evidence-only batches have no hosted checkpoint. Require their exact
    // recorded start so a stale or missing hosted lease cannot use this path.
    const evidence = await tx.query(`SELECT 1 FROM canonical_lifecycle_events e
      WHERE e.turn_id=$1 AND e.run_attempt_id=$2 AND e.event_type='delegation.observed'
        AND e.event_json->'payload'->>'provider'='native'
        AND e.event_json->'payload'->>'delegationId'=$3
        AND e.event_json->'payload'->>'childTurnId'=$4
        AND e.event_json->'payload'->>'status'='working'
        AND e.event_json->'payload'->'childTurnStarted'='true'::jsonb
        AND e.event_json->'payload'->'cloudTask' IS NULL
        AND e.event_json->'payload'->'parentDelegationId' IS NULL
        AND NOT EXISTS (SELECT 1 FROM hosted_workers WHERE worker_id=$3)`, args);
    if (evidence.rowCount !== 1) throw new Error("Hosted worker report fenced");
    return [];
  }
  const checkpoint = z.array(z.unknown()).min(1).max(63).parse(rows[0]!.checkpoint);
  const pending = pendingCheckpoint.parse(checkpoint.pop());
  if (pending.remaining.lifetimeGeneration !== rows[0]!.generation ||
      checkpoint.length !== 2 * (pending.remaining.lifetimeGeneration - 1))
    throw new Error("Invalid prepared worker generation");
  const before = claimedBalance(rows[0]!.remaining, pending.remaining.lifetimeGeneration);
  const grants = pending.remaining.admitted.workspace - before.admitted.workspace;
  const nested = await completedNestedReports(tx, turn, attempt, workerId, childTurnId,
    z.string().parse(rows[0]!.thread_id), z.string().parse(rows[0]!.provider_child_id),
    grants <= before.delegations ? grants : 0);
  const messages = pending.state === "non_resumable" ? [] : history.parse([
    ...checkpoint, { role: "user", content: pending.assignment }, { role: "assistant", content },
  ]);
  const result = await tx.query(`UPDATE hosted_workers SET state=$5, remaining=$6::jsonb,
    checkpoint=$7::jsonb, updated_at=now()
    WHERE turn_id=$1 AND attempt_id=$2 AND worker_id=$3 AND worker_id || '_' || generation=$4
      AND state='running' AND idle_messages='[]'::jsonb`,
    [...args, pending.state, JSON.stringify(pending.remaining), JSON.stringify(messages)]);
  if (result.rowCount !== 1) throw new Error("Hosted worker completion fenced");
  return nested;
}
