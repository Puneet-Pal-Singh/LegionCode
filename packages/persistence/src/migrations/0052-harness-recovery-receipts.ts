import type { SqlMigration } from "./types.js";

export const harnessRecoveryReceiptsMigration: SqlMigration = {
  id: "0052_harness_recovery_receipts",
  description: "Retain private restart evidence and reply claims under original harness observation receipts",
  statements: [
    `ALTER TABLE harness_observation_receipts
      ADD COLUMN recovery_classified BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN recovery_observation_json JSONB
      CONSTRAINT harness_recovery_observation_kind
        CHECK (recovery_observation_json IS NULL OR COALESCE(
          jsonb_typeof(recovery_observation_json)='object' AND
          recovery_observation_json->'payload'->>'kind' IN (
            'approval_requested','user_input_requested','external_terminal','quiescence'
          ), FALSE))`,
    `CREATE TABLE harness_reply_claims (
      turn_id TEXT NOT NULL,
      process_generation TEXT NOT NULL,
      request_sequence BIGINT NOT NULL,
      origin_json JSONB NOT NULL,
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (turn_id,process_generation,request_sequence),
      FOREIGN KEY (turn_id,process_generation,request_sequence)
        REFERENCES harness_observation_receipts(turn_id,process_generation,sequence)
        ON DELETE CASCADE
    )`,
  ],
};
