import { transitionWorkerDelivery } from "@repo/event-store";
import {
  DelegationIdSchema, MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, ObservedDelegationSchema,
  observedDelegationIdentityInput, type ObservedDelegation,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { SqlClient, SqlRow } from "../sql.js";
import type { NativeProviderBindingScope } from "../turn-admissions/native-provider-binding.js";
import { lockCanonicalLifecycleTurn } from "./PostgresLifecycleEventStore.js";

const quota = z.object({
  steps: z.number().int().min(0).max(32),
  tools: z.number().int().min(0).max(48),
  output_tokens: z.number().int().min(0).max(65536),
  delegations: z.number().int().min(0).max(MAX_NESTED_WORKERS),
}).strict();
type Remaining = z.infer<typeof quota>;
const history = z.array(z.object({
  role: z.enum(["user", "assistant"]), content: z.string().min(1).max(65536),
}).strict()).max(64);
const idleEntry = z.object({
  id: z.string().regex(/^toolcall_[a-f0-9]{64}$/u),
  kind: z.enum(["message", "question"]),
  message: z.string().trim().min(1).max(2048),
}).strict();
const idleQueue = z.array(idleEntry).max(4).refine(
  entries => new Set(entries.map(entry => entry.id)).size === entries.length,
  "Duplicate worker inbox identity",
);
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
  return { identity: direct, generation: generation.parse(row.generation), remaining: quota.parse(row.remaining) };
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
      WHERE ${authorized} AND state='ready' AND ${settledOwner} AND ${superseded}`, scope.slice(0, 5));
  }

  list() {
    return this.run(async (tx, scope) => {
      await this.retireSuperseded(tx, scope);
      // Retire spent handles before selecting the bounded page so they
      // cannot hide usable workers or reserve names in the next attempt.
      await tx.query(`UPDATE hosted_workers SET state='non_resumable', checkpoint='[]', idle_messages='[]'
        WHERE ${authorized} AND state='ready' AND ${settled}
          AND (generation>=32 OR (remaining->>'steps')::int<=0 OR (remaining->>'output_tokens')::int<=0)`,
        scope.slice(0, 5));
      const { rows } = await tx.query(`SELECT worker_id, identity_json, generation, remaining, state, idle_messages
        FROM hosted_workers WHERE ${authorized} AND state IN ('ready','non_resumable','stopped')
          AND attempt_id<>$6 AND ${settled}
        ORDER BY (state='ready') DESC, updated_at DESC, worker_id LIMIT $7`, [...scope.slice(0, 5), this.owner.runAttemptId, MAX_DIRECT_WORKERS]);
      return rows.map(row => ({ ...header(row), resumable: row.state === "ready",
        idle: row.state === "ready" ? idleQueue.parse(row.idle_messages).map(({ id, kind }) => ({ id, kind })) : [] }));
    });
  }

  async create(identity: ObservedDelegation, remaining: Remaining) {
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
        JSON.stringify(direct), JSON.stringify(quota.parse(remaining))]);
      return result.rowCount === 1;
    });
  }

  queue(id: string, current: number, value: z.infer<typeof idleEntry>) {
    const entry = idleEntry.parse(value);
    return this.run(async (tx, scope) => {
      const params = [...scope, DelegationIdSchema.parse(id), generation.parse(current)];
      const { rows } = await tx.query(`SELECT idle_messages FROM hosted_workers
        WHERE ${authorized} AND worker_id=$9 AND generation=$10 AND generation<32
          AND (remaining->>'steps')::int>0 AND (remaining->>'output_tokens')::int>0
          AND ((state IN ('ready','checkout_required') AND ${leased}) OR (state='ready' AND ${settled}))
        FOR UPDATE`, params);
      if (!rows.length) return "offline" as const;
      const entries = idleQueue.parse(rows[0]!.idle_messages);
      const prior = entries.find(item => item.id === entry.id);
      if (prior) return prior.kind === entry.kind && prior.message === entry.message
        ? "queued" as const : "conflict" as const;
      if (entries.length === 4) return "full" as const;
      const result = await tx.query(`UPDATE hosted_workers SET idle_messages=$3::jsonb
        WHERE worker_id=$1 AND generation=$2`, [id, current, JSON.stringify([...entries, entry])]);
      if (result.rowCount !== 1) throw new Error("Worker queue fenced");
      return "queued" as const;
    });
  }

  resume(id: string, previous: number, update?: z.infer<typeof idleEntry>) {
    const wake = idleEntry.optional().parse(update);
    return this.run(async (tx, scope) => {
      // A lost queue receipt can leave the caller's header count stale.
      // Reserve the wake slot under the same lock as the generation claim.
      if (wake) {
        const pending = await tx.query(`SELECT idle_messages FROM hosted_workers
          WHERE ${authorized} AND worker_id=$9 AND generation=$10 AND generation<32
            AND ((state IN ('ready','checkout_required') AND ${leased}) OR (state='ready' AND ${settled}))
          FOR UPDATE`, [...scope, DelegationIdSchema.parse(id), generation.parse(previous)]);
        if (!pending.rows.length) return;
        const entries = idleQueue.parse(pending.rows[0]!.idle_messages);
        if (entries.some(entry => entry.id === wake.id)) return "conflict" as const;
        if (entries.length >= 4) return "full" as const;
      }
      const { rows } = await tx.query(`UPDATE hosted_workers SET turn_id=$6, attempt_id=$7, claim_id=$8,
        generation=generation+1, state='running', idle_messages=idle_messages || $11::jsonb, updated_at=now()
        WHERE ${authorized} AND worker_id=$9 AND generation=$10 AND generation<32
        AND ((state IN ('ready','checkout_required') AND ${leased}) OR (state='ready' AND ${settled}))
        RETURNING worker_id, identity_json, generation, remaining, checkpoint, idle_messages`,
        [...scope, DelegationIdSchema.parse(id), generation.parse(previous), JSON.stringify(wake ? [wake] : [])]);
      const row = rows[0];
      if (!row) return;
      const saved = header(row);
      const messages = history.parse(row.checkpoint);
      if (messages.length !== previous * 2 || messages.some((m, i) => m.role !== (i % 2 ? "assistant" : "user")) ||
          !saved.remaining.steps || !saved.remaining.output_tokens) throw new Error("Invalid worker checkpoint");
      // The running generation owns the entire batch, including its wake.
      // A lost claim receipt must never make the predecessor resumable.
      return { ...saved, messages, idle: idleQueue.parse(row.idle_messages) };
    });
  }

  confirmHandoff(id: string, current: number, batch: readonly z.infer<typeof idleEntry>[]) {
    const expected = idleQueue.parse(batch);
    if (!expected.length) throw new Error("Empty worker inbox handoff");
    return this.run(async (tx, scope) => {
      // Enqueue already checks exact content on duplicate identities. Verify
      // every ordered receipt in the durable journal before provider claim.
      // A lost clear receipt is retryable only against that same journal.
      const result = await tx.query(`UPDATE hosted_workers SET idle_messages='[]'
        WHERE ${authorized} AND ${leased} AND worker_id=$9 AND generation=$10 AND state='running'
          AND (idle_messages=$11::jsonb OR idle_messages='[]'::jsonb)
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

  check(id: string, current: number) {
    return this.run(async (tx, scope) => {
      const result = await tx.query(`SELECT 1 FROM hosted_workers WHERE ${authorized} AND ${leased}
        AND worker_id=$9 AND generation=$10 AND state='running'`, [...scope, id, current]);
      if (!result.rowCount) throw new Error("Hosted worker lease lost");
    });
  }

  finish(id: string, current: number, remaining: Remaining, assignment: string, writable: boolean) {
    return this.run(async (tx, scope) => {
      const { rows } = await tx.query(`SELECT w.remaining, d.entries FROM hosted_workers w
        LEFT JOIN private_worker_deliveries d ON d.turn_id=w.turn_id AND d.run_attempt_id=w.attempt_id
        WHERE w.worker_id=$1 AND w.turn_id=$2 AND w.attempt_id=$3 AND w.generation=$4 FOR UPDATE OF w`,
        [id, this.owner.turnId, this.owner.runAttemptId, current]);
      const before = quota.parse(rows[0]?.remaining);
      const after = quota.parse(remaining);
      if (after.steps >= before.steps || after.tools > before.tools || after.output_tokens > before.output_tokens ||
          after.delegations > before.delegations) throw new Error("Invalid worker allowance");
      const report = transitionWorkerDelivery(rows[0]?.entries ?? [], null).entries.find(e =>
        e.workerId === id && e.childTurnId === id + "_" + current && e.kind === "result" && e.messageId === "final");
      // A completed observation proves the work finished, not that its report
      // is durable. Never construct a reply from in-memory provider output.
      const available = after.steps > 0 && after.output_tokens > 0 && current < 32;
      const pair = report && available && history.parse([
        { role: "user", content: assignment }, { role: "assistant", content: report.content },
      ]);
      const result = await tx.query(`UPDATE hosted_workers SET state=$11,
        checkpoint=CASE WHEN $12::jsonb IS NULL THEN '[]'::jsonb ELSE checkpoint || $12::jsonb END,
        remaining=$13::jsonb, updated_at=now() WHERE ${authorized} AND ${leased}
        AND worker_id=$9 AND generation=$10 AND state='running' AND idle_messages='[]'::jsonb`, [...scope, id, current,
        !pair ? "non_resumable" : writable ? "checkout_required" : "ready",
        pair ? JSON.stringify(pair) : null, JSON.stringify(after)]);
      if (!result.rowCount) throw new Error("Hosted worker completion fenced");
      // Report delivery remains independent of future execution capacity.
      return Boolean(report);
    });
  }

  retire(id: string, current: number, state: "closed" | "stopped" | "non_resumable") {
    return this.run(async (tx, scope) => {
      const result = await tx.query(`UPDATE hosted_workers SET state=$11, checkpoint='[]', idle_messages='[]', updated_at=now()
        WHERE ${authorized} AND worker_id=$9 AND generation=$10
        AND (${leased} OR (state='ready' AND ${settled} AND $11 IN ('closed','stopped')))`,
        [...scope, id, current, state]);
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
const superseded = `EXISTS (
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
  SELECT 1 FROM hidden WHERE hidden.turn_id=hosted_workers.turn_id
)`;

const settled = `(${settledOwner} AND NOT ${superseded})`;
