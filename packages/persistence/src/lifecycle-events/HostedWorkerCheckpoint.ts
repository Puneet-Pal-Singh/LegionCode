import { MAX_NESTED_WORKERS } from "@repo/platform-protocol";
import { z } from "zod";
import type { SqlClient } from "../sql.js";

export const quota = z.object({
  steps: z.number().int().min(0).max(32),
  tools: z.number().int().min(0).max(48),
  output_tokens: z.number().int().min(0).max(65536),
  delegations: z.number().int().min(0).max(MAX_NESTED_WORKERS),
}).strict();
export type Remaining = z.infer<typeof quota>;
export const history = z.array(z.object({
  role: z.enum(["user", "assistant"]), content: z.string().min(1).max(65536),
}).strict()).max(64);

// Only a running generation can have this private, unpaired tail. It grants
// no continuation rights and terminal cleanup discards it without a report.
export const pendingCheckpoint = z.object({
  assignment: z.string().min(1).max(65536),
  remaining: quota,
  state: z.enum(["non_resumable", "checkout_required", "ready"]),
}).strict();

// Called inside the journal transaction, including on deferred delivery.
// A duplicate receipt or a nested result cannot advance a generation twice.
export async function commitWorkerReport(tx: SqlClient, turn: string, attempt: string,
  message: { workerId: string; childTurnId: string; content: string }) {
  const { workerId, childTurnId, content } = message;
  const args = [turn, attempt, workerId, childTurnId];
  const { rows } = await tx.query(`SELECT w.checkpoint FROM hosted_workers w
    JOIN canonical_turn_admissions a ON a.turn_id=w.turn_id AND a.run_attempt_id=w.attempt_id
      AND a.execution_claim_id=w.claim_id AND a.session_id=w.session_id
      AND a.thread_id=w.thread_id AND a.workspace_id=w.workspace_id
    WHERE w.turn_id=$1 AND w.attempt_id=$2 AND w.worker_id=$3
      AND w.worker_id || '_' || w.generation=$4 AND w.state='running'
      AND a.execution_state='running' AND a.admission_state='admitted' FOR UPDATE OF w`, args);
  if (!rows.length) return;
  const checkpoint = z.array(z.unknown()).min(1).max(63).parse(rows[0]!.checkpoint);
  const pending = pendingCheckpoint.parse(checkpoint.pop());
  const messages = pending.state === "non_resumable" ? [] : history.parse([
    ...checkpoint, { role: "user", content: pending.assignment }, { role: "assistant", content },
  ]);
  const result = await tx.query(`UPDATE hosted_workers SET state=$5, remaining=$6::jsonb,
    checkpoint=$7::jsonb, updated_at=now()
    WHERE turn_id=$1 AND attempt_id=$2 AND worker_id=$3 AND worker_id || '_' || generation=$4
      AND state='running' AND idle_messages='[]'::jsonb`,
    [...args, pending.state, JSON.stringify(pending.remaining), JSON.stringify(messages)]);
  if (result.rowCount !== 1) throw new Error("Hosted worker completion fenced");
}
