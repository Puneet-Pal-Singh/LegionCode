import {
  DelegationIdSchema, MAX_DIRECT_WORKERS, ObservedDelegationSchema,
  WorkerBudgetBalanceSchema, type WorkerBudgetBalance,
  observedDelegationIdentityInput, type ObservedDelegation,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { SqlClient, SqlRow } from "../sql.js";
import type { NativeProviderBindingScope } from "../turn-admissions/native-provider-binding.js";
import { claimedBalance, completedBalance, openingBalance, resumableBalance } from "./HostedWorkerQuota.js";
import { lockCanonicalLifecycleTurn } from "./PostgresLifecycleEventStore.js";
import { history, pendingCheckpoint } from "./HostedWorkerCheckpoint.js";

// Inventory can include legacy generations with no recoverable lifetime
// ledger. This display-only tombstone is never written back or restorable.
const unavailableBalance = () => WorkerBudgetBalanceSchema.parse({
  steps: 0, tools: 0, output_tokens: 0, delegations: 0, depth: 0, fanout: 0,
  followups: 0, lifetimeGeneration: 1, admitted: { workspace: 0, evidence: 0 },
});
const idleEntry = z.object({
  id: z.string().regex(/^toolcall_[a-f0-9]{64}$/u),
  kind: z.enum(["message", "question"]),
  message: z.string().trim().min(1).max(2048),
}).strict();
function uniqueIds(entries: readonly { id: string }[]) {
  return new Set(entries.map(entry => entry.id)).size === entries.length;
}
const idleQueue = z.array(idleEntry).max(4).refine(uniqueIds, "Duplicate worker inbox identity");
const protectedEntry = idleEntry.extend({
  sender: z.object({
    turnId: z.string().min(1), attemptId: z.string().min(1),
    claimId: z.string().min(1), authority: z.string().min(1),
  }).strict(),
});
const protectedQueue = z.array(protectedEntry).max(4).refine(uniqueIds, "Duplicate worker inbox identity");
const generation = z.number().int().min(1).max(32);

export type HostedWorkerOwner = NativeProviderBindingScope & { claimId: string; authority: string };

function header(row: SqlRow) {
  const identity = ObservedDelegationSchema.parse(row.identity_json);
  if (identity.provider !== "native" || identity.parentDelegationId || identity.delegationId !== row.worker_id ||
      identity.status !== "working" || identity.childTurnId || identity.title !== identity.reportedAgentNickname)
    throw new Error("Invalid hosted worker identity");
  // Reconstruct the opening identity from an allowlist. A persisted progress
  // payload or reply must never become part of a new public observation.
  const { delegationId, providerChildId, title, reportedModel, reportedAgentRole } = identity;
  const direct = ObservedDelegationSchema.parse({ delegationId, providerChildId, title, reportedModel,
    reportedAgentRole, reportedAgentNickname: title, provider: "native", status: "working" });
  return { identity: direct, generation: generation.parse(row.generation) };
}

// The turn lock serializes against terminal replay and the session lock serializes
// capacity decisions. No database transaction spans provider or sandbox work.
export class PostgresHostedWorkers {
  constructor(private readonly client: SqlClient, private readonly owner: HostedWorkerOwner) {}

  private run<T>(operation: (tx: SqlClient, scope: string[]) => Promise<T>) {
    const o = this.owner;
    return this.client.transaction(async tx => {
      await lockCanonicalLifecycleTurn(tx, o.turnId);
      const scope = [o.sessionId, o.userId, o.workspaceId, o.threadId, o.authority,
        o.turnId, o.runAttemptId, o.claimId];
      const parent = await tx.query(`SELECT 1 FROM canonical_turn_admissions a
        JOIN sessions s ON s.id=a.session_id AND s.active_run_id=a.run_id AND s.current_turn_id=a.turn_id
        JOIN tasks t ON t.id=s.task_id AND t.user_id=s.user_id
        JOIN runs r ON r.id=a.run_id AND r.session_id=s.id AND r.user_id=s.user_id
        WHERE s.archived_at IS NULL AND t.archived_at IS NULL
          AND (r.workspace_id IS NULL OR r.workspace_id=s.workspace_id)
          AND (t.workspace_id IS NULL OR t.workspace_id=s.workspace_id)
          AND s.id=$1 AND s.user_id=$2 AND s.workspace_id::text=$3 AND s.thread_id=$4
          AND a.workspace_id=$3 AND a.thread_id=$4 AND a.turn_id=$5 AND a.run_attempt_id=$6
          AND a.execution_claim_id=$7 AND a.run_id=$8 AND a.admission_state='admitted'
          AND a.execution_state='running' AND a.native_provider_binding_json IS NOT NULL FOR UPDATE OF s,a`,
        [o.sessionId, o.userId, o.workspaceId, o.threadId, o.turnId, o.runAttemptId, o.claimId, o.runId]);
      if (parent.rowCount !== 1) throw new Error("Hosted worker execution fenced");
      return operation(tx, scope);
    });
  }

  // The partial unique index reserves open names even for hidden handles.
  // Release only this authority's settled, superseded checkpoints.
  private async retireSuperseded(tx: SqlClient, scope: string[]) {
    await tx.query(`UPDATE hosted_workers SET state='non_resumable', checkpoint='[]', idle_messages='[]'
      WHERE ${authorized} AND state IN ('ready','checkout_required') AND ${settledOwner} AND ${superseded}`, scope.slice(0, 5));
  }

  private protect(entry: z.infer<typeof idleEntry>) {
    const { turnId, runAttemptId, claimId, authority } = this.owner;
    return protectedEntry.parse({ ...entry, sender: { turnId, attemptId: runAttemptId, claimId, authority } });
  }

  private async retireSpent(tx: SqlClient, scope: string[]) {
    // Check the authorized open set before pagination and capacity decisions.
    // Never infer a fresh grant from legacy four-field JSON or cast raw JSON in SQL.
    const owner = scope.slice(0, 5);
    const { rows } = await tx.query(`SELECT worker_id, generation, remaining, state FROM hosted_workers
      WHERE ${authorized} AND state IN ('ready','checkout_required') AND ${settled} FOR UPDATE`, owner);
    for (const row of rows) {
      const current = generation.parse(row.generation);
      if (row.state === "ready" && resumableBalance(row.remaining, current)) continue;
      await tx.query(`UPDATE hosted_workers SET state='non_resumable', checkpoint='[]', idle_messages='[]'
        WHERE ${authorized} AND worker_id=$6 AND generation=$7 AND state IN ('ready','checkout_required')
          AND ${settled}`, [...owner, DelegationIdSchema.parse(row.worker_id), current]);
    }
  }

  list() {
    return this.run(async (tx, scope) => {
      await this.retireSuperseded(tx, scope);
      await this.retireSpent(tx, scope);
      const { rows } = await tx.query(`SELECT worker_id, identity_json, generation, remaining, state, ${eligibleIdle} AS idle_messages
        FROM hosted_workers WHERE ${authorized} AND state IN ('ready','non_resumable','stopped')
          AND attempt_id<>$7 AND ${settled}
        ORDER BY (state='ready') DESC, updated_at DESC, worker_id LIMIT $9`, [...scope, MAX_DIRECT_WORKERS]);
      return rows.map(row => {
        const saved = header(row);
        const snapshot = row.state === "ready" && resumableBalance(row.remaining, saved.generation);
        if (snapshot) return { ...saved, resumable: true, remaining: snapshot,
          idle: protectedQueue.parse(row.idle_messages).map(({ id, kind }) => ({ id, kind })) };
        const balance = WorkerBudgetBalanceSchema.safeParse(row.remaining);
        return { ...saved, resumable: false, idle: [], balanceUnavailable: !balance.success,
          remaining: balance.success ? balance.data : unavailableBalance() };
      });
    });
  }

  async create(identity: ObservedDelegation, remaining: WorkerBudgetBalance) {
    const balance = openingBalance(remaining);
    const { delegationId, providerChildId, title, reportedModel, reportedAgentRole } = identity;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
      observedDelegationIdentityInput("native", this.owner.runAttemptId, providerChildId)));
    const expected = "dlg_" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (delegationId !== expected || identity.parentDelegationId || identity.provider !== "native" ||
        providerChildId.startsWith("nested:")) throw new Error("Invalid direct worker ancestry");
    const direct = ObservedDelegationSchema.parse({ delegationId, providerChildId, title, reportedModel,
      reportedAgentRole, reportedAgentNickname: title, provider: "native", status: "working" });
    return this.run(async (tx, scope) => {
      await this.retireSuperseded(tx, scope);
      await this.retireSpent(tx, scope);
      const { rows } = await tx.query(`SELECT 1 FROM hosted_workers WHERE session_id=$1
        AND (attempt_id=$2 OR state='running' OR (state IN ('ready','checkout_required') AND authority=$3))
        LIMIT $4`,
        [this.owner.sessionId, this.owner.runAttemptId, this.owner.authority, MAX_DIRECT_WORKERS]);
      if (rows.length >= MAX_DIRECT_WORKERS) return false;
      const result = await tx.query(`INSERT INTO hosted_workers
        (session_id,user_id,workspace_id,thread_id,authority,turn_id,attempt_id,claim_id,worker_id,
         name_key,identity_json,remaining,generation,state,checkpoint)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,1,'running','[]')
        ON CONFLICT DO NOTHING`, [...scope, delegationId, title.normalize("NFKC").toLowerCase(),
        JSON.stringify(direct), JSON.stringify(balance)]);
      return result.rowCount === 1;
    });
  }

  queue(id: string, current: number, value: z.infer<typeof idleEntry>) {
    const entry = this.protect(idleEntry.parse(value));
    return this.run(async (tx, scope) => {
      const params = [...scope, DelegationIdSchema.parse(id), generation.parse(current)];
      const { rows } = await tx.query(lockCheckpoint, params);
      const row = rows[0];
      if (!row || !resumableBalance(row.remaining, current)) return "offline" as const;
      const entries = protectedQueue.parse(row.idle_messages);
      const prior = entries.find(item => item.id === entry.id);
      if (prior) return prior.sender.turnId === entry.sender.turnId && prior.sender.attemptId === entry.sender.attemptId &&
        prior.sender.claimId === entry.sender.claimId && prior.kind === entry.kind && prior.message === entry.message
        ? "queued" as const : "conflict" as const;
      if (entries.length === 4) return "full" as const;
      const result = await tx.query(`UPDATE hosted_workers SET idle_messages=$11::jsonb
        WHERE ${eligible}`, [...params, JSON.stringify([...entries, entry])]);
      if (result.rowCount !== 1) throw new Error("Worker queue fenced");
      return "queued" as const;
    });
  }

  resume(id: string, previous: number, update?: z.infer<typeof idleEntry>) {
    const wake = idleEntry.optional().parse(update);
    return this.run(async (tx, scope) => {
      // A lost queue receipt can leave the caller's header count stale.
      // Reserve the wake slot under the same lock as the generation claim.
      const params = [...scope, DelegationIdSchema.parse(id), generation.parse(previous)];
      const pending = await tx.query(lockCheckpoint, params);
      const checkpoint = pending.rows[0];
      if (!checkpoint) return;
      const remaining = resumableBalance(checkpoint.remaining, previous);
      if (!remaining) return;
      const entries = protectedQueue.parse(checkpoint.idle_messages);
      if (wake) {
        if (entries.some(entry => entry.id === wake.id)) return "conflict" as const;
        if (entries.length >= 4) return "full" as const;
        entries.push(this.protect(wake));
      }
      const { rows } = await tx.query(`UPDATE hosted_workers SET turn_id=$6, attempt_id=$7, claim_id=$8,
        generation=generation+1, state='running', idle_messages=$11::jsonb, updated_at=now()
        WHERE ${eligible}
        RETURNING worker_id, identity_json, generation, checkpoint, idle_messages`,
        [...params, JSON.stringify(entries)]);
      const row = rows[0];
      if (!row) return;
      const saved = header(row);
      const messages = history.parse(row.checkpoint);
      if (messages.length !== previous * 2 || messages.some((m, i) => m.role !== (i % 2 ? "assistant" : "user")) ||
          saved.generation !== previous + 1) throw new Error("Invalid worker checkpoint");
      // The running generation owns the entire batch, including its wake.
      // A lost claim receipt must never make the predecessor resumable.
      const idle = protectedQueue.parse(row.idle_messages).map(({ id, kind, message }) => ({ id, kind, message }));
      return { ...saved, remaining, messages, idle };
    });
  }

  confirmHandoff(id: string, current: number, batch: readonly z.infer<typeof idleEntry>[]) {
    const expected = idleQueue.parse(batch);
    if (!expected.length) throw new Error("Empty worker inbox handoff");
    return this.run(async (tx, scope) => {
      await this.lockClaim(tx, scope, id, current);
      // Enqueue already checks exact content on duplicate identities. Verify
      // every ordered receipt in the durable journal before provider claim.
      // A lost clear receipt is retryable only against that same journal.
      const result = await tx.query(`UPDATE hosted_workers SET idle_messages='[]'
        WHERE ${authorized} AND ${leased} AND worker_id=$9 AND generation=$10 AND state='running'
          AND (idle_messages='[]'::jsonb OR (SELECT jsonb_agg(mail.entry - 'sender' ORDER BY mail.ordinality)
            FROM jsonb_array_elements(idle_messages) WITH ORDINALITY AS mail(entry, ordinality))=$11::jsonb)
          AND (SELECT jsonb_agg(inbox.entry->>'messageId' ORDER BY inbox.ordinality)
            FROM private_worker_deliveries d
            CROSS JOIN LATERAL jsonb_array_elements(d.entries) WITH ORDINALITY AS inbox(entry, ordinality)
            WHERE d.turn_id=$6 AND d.run_attempt_id=$7 AND inbox.entry->>'kind'='inbox'
              AND inbox.entry->>'workerId'=$9 AND inbox.entry->>'childTurnId'=$12
              AND jsonb_exists($13::jsonb, inbox.entry->>'messageId')
            HAVING bool_and(inbox.entry->>'state'='pending'))=$13::jsonb`,
        [...scope, DelegationIdSchema.parse(id), generation.parse(current), JSON.stringify(expected),
          id + "_" + current, JSON.stringify(expected.map(entry => entry.id))]);
      if (result.rowCount !== 1) throw new Error("Worker inbox handoff unconfirmed");
    });
  }

  private async lockClaim(tx: SqlClient, scope: string[], id: string, current: number) {
    const { rows } = await tx.query(`SELECT remaining FROM hosted_workers WHERE ${authorized} AND ${leased}
      AND worker_id=$9 AND generation=$10 AND state='running' FOR UPDATE`,
      [...scope, DelegationIdSchema.parse(id), generation.parse(current)]);
    if (!rows[0]) throw new Error("Hosted worker lease lost");
    return claimedBalance(rows[0].remaining, current);
  }

  check(id: string, current: number) {
    return this.run(async (tx, scope) => {
      await this.lockClaim(tx, scope, id, current);
    });
  }

  prepareReport(id: string, current: number, remaining: WorkerBudgetBalance, assignment: string, writable: boolean) {
    return this.run(async (tx, scope) => {
      const params = [...scope, DelegationIdSchema.parse(id), generation.parse(current)];
      const before = await this.lockClaim(tx, scope, id, current);
      const after = completedBalance(before, current, remaining);
      const available = resumableBalance(after, current);
      const pending = pendingCheckpoint.parse({ assignment, remaining: after,
        state: !available ? "non_resumable" : writable ? "checkout_required" : "ready" });
      const result = await tx.query(`UPDATE hosted_workers SET checkpoint=checkpoint || $11::jsonb
        WHERE ${authorized} AND ${leased} AND worker_id=$9 AND generation=$10 AND state='running'
          AND idle_messages='[]'::jsonb AND jsonb_array_length(checkpoint)=2*(generation-1)`,
        [...params, JSON.stringify([pending])]);
      if (result.rowCount !== 1) throw new Error("Hosted worker report preparation fenced");
    });
  }

  confirmReport(id: string, current: number) {
    return this.run(async (tx, scope) => {
      const result = await tx.query(`SELECT 1 FROM hosted_workers WHERE ${authorized} AND ${leased}
        AND worker_id=$9 AND generation=$10 AND state IN ('ready','checkout_required')`, [...scope, id, current]);
      return result.rowCount === 1;
    });
  }

  retire(id: string, current: number, state: "closed" | "stopped" | "non_resumable") {
    return this.run(async (tx, scope) => {
      // Stop and cleanup must work even if the stored balance is unreadable.
      const terminal = z.enum(["closed", "stopped", "non_resumable"]).parse(state);
      const result = await tx.query(`UPDATE hosted_workers SET state=$11, checkpoint='[]', idle_messages='[]', updated_at=now()
        WHERE ${authorized} AND worker_id=$9 AND generation=$10
        AND (${leased} OR (state='ready' AND ${settled} AND $11 IN ('closed','stopped')))`,
        [...scope, DelegationIdSchema.parse(id), generation.parse(current), terminal]);
      if (!result.rowCount) throw new Error("Hosted worker retirement fenced");
    });
  }
}

const authorized = "session_id=$1 AND user_id=$2 AND workspace_id=$3 AND thread_id=$4 AND authority=$5";
const leased = "turn_id=$6 AND attempt_id=$7 AND claim_id=$8";

const settledOwner = `EXISTS (SELECT 1 FROM canonical_turn_admissions prior
  WHERE prior.turn_id=hosted_workers.turn_id AND prior.run_attempt_id=hosted_workers.attempt_id
    AND prior.execution_claim_id=hosted_workers.claim_id AND prior.session_id=hosted_workers.session_id
    AND prior.thread_id=hosted_workers.thread_id AND prior.workspace_id=hosted_workers.workspace_id
    AND prior.admission_state='admitted' AND prior.execution_state='settled')`;

// Match transcript projection across the entire continuation chain. Include
// admitted revisions even before the replacement prompt has been projected.
// UNION deduplicates visits in both directions, including malformed cycles.
const supersededFor = (turn: "hosted_workers.turn_id" | "sender.turn_id") => `EXISTS (
  WITH RECURSIVE revisions(turn_id) AS (
    SELECT revision_of_turn_id FROM canonical_turn_admissions
      WHERE session_id=$1 AND admission_state='admitted' AND revision_of_turn_id IS NOT NULL
    UNION
    SELECT content_json #>> '{metadata,canonicalIdentity,revisionOfTurnId}' FROM message_parts
      WHERE session_id=$1 AND content_json #>> '{metadata,canonicalIdentity,revisionOfTurnId}' IS NOT NULL
  ), hidden(turn_id) AS (
    SELECT turn_id FROM revisions
    UNION
    SELECT CASE WHEN a.turn_id=h.turn_id THEN a.continuation_of_turn_id ELSE a.turn_id END
    FROM hidden h JOIN canonical_turn_admissions a
      ON a.session_id=$1 AND a.admission_state='admitted' AND a.continuation_of_turn_id IS NOT NULL
      AND (a.turn_id=h.turn_id OR a.continuation_of_turn_id=h.turn_id)
  )
  SELECT 1 FROM hidden WHERE hidden.turn_id=${turn}
)`;

const superseded = supersededFor("hosted_workers.turn_id");
const settled = `(${settledOwner} AND NOT ${superseded})`;

// A worker's lease identifies the recipient, never the author of idle mail.
// Filter before counting slots or exposing headers, and again under the claim
// lock. Only the current claim may use mail before a successful terminal.
// A failed parent's worker results survive without extending steering authority.
const eligibleIdle = `COALESCE((
  SELECT jsonb_agg(mail.entry ORDER BY mail.ordinality)
  FROM jsonb_array_elements(hosted_workers.idle_messages) WITH ORDINALITY AS mail(entry, ordinality)
  JOIN canonical_turn_admissions sender ON sender.turn_id=mail.entry->'sender'->>'turnId'
    AND sender.run_attempt_id=mail.entry->'sender'->>'attemptId'
    AND sender.execution_claim_id=mail.entry->'sender'->>'claimId'
  JOIN runs source ON source.id=sender.run_id AND source.session_id=sender.session_id
    AND source.user_id::text=$2 AND (source.workspace_id IS NULL OR source.workspace_id::text=$3)
  WHERE sender.session_id=$1 AND sender.workspace_id=$3 AND sender.thread_id=$4
    AND mail.entry->'sender'->>'authority'=$5 AND sender.admission_state='admitted'
    AND NOT ${supersededFor("sender.turn_id")}
    AND ((sender.turn_id=$6 AND sender.run_attempt_id=$7 AND sender.execution_claim_id=$8
          AND sender.execution_state='running')
      OR (sender.execution_state='settled' AND EXISTS (
        SELECT 1 FROM canonical_lifecycle_events e WHERE e.turn_id=sender.turn_id
          AND e.event_type IN ('turn.completed','turn.failed','turn.interrupted')
        HAVING count(*)=1 AND bool_and(e.thread_id=sender.thread_id
          AND e.run_attempt_id=sender.run_attempt_id AND e.event_type='turn.completed')
      )))
), '[]'::jsonb)`;

const eligible = `${authorized} AND worker_id=$9 AND generation=$10
  AND ((state IN ('ready','checkout_required') AND ${leased}) OR (state='ready' AND ${settled}))`;
const lockCheckpoint = `SELECT remaining, ${eligibleIdle} AS idle_messages FROM hosted_workers WHERE ${eligible} FOR UPDATE`;
