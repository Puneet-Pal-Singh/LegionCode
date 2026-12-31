import type { SqlMigration } from "./types.js";

export const hostedWorkersMigration: SqlMigration = {
  id: "0060_hosted_workers",
  description: "Fence private hosted worker generations by admitted execution",
  statements: [
    `CREATE TABLE hosted_workers (
      worker_id TEXT PRIMARY KEY,
      session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      authority TEXT NOT NULL,
      turn_id TEXT NOT NULL REFERENCES canonical_turn_admissions(turn_id) ON DELETE CASCADE,
      attempt_id TEXT NOT NULL,
      claim_id TEXT NOT NULL,
      generation INTEGER NOT NULL CHECK (generation BETWEEN 1 AND 32),
      name_key TEXT NOT NULL,
      identity_json JSONB NOT NULL,
      remaining JSONB NOT NULL,
      checkpoint JSONB NOT NULL CHECK (jsonb_typeof(checkpoint) = 'array' AND jsonb_array_length(checkpoint) <= 64),
      state TEXT NOT NULL CHECK (state IN ('running','ready','checkout_required','non_resumable','stopped','closed')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
    `CREATE UNIQUE INDEX hosted_workers_open_name ON hosted_workers(session_id, authority, name_key)
      WHERE state IN ('running','ready','checkout_required')`,
    `CREATE INDEX hosted_workers_owner ON hosted_workers(turn_id, attempt_id)`,
    `CREATE INDEX hosted_workers_recent ON hosted_workers(session_id, updated_at DESC)`,
  ],
};
