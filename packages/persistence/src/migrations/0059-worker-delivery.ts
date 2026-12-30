import type { SqlMigration } from "./types.js";

export const workerDeliveryMigration: SqlMigration = {
  id: "0059_worker_delivery",
  description: "Retain private worker deliveries separately from canonical activity",
  statements: [
    `CREATE TABLE private_worker_deliveries (
      turn_id TEXT PRIMARY KEY REFERENCES canonical_turn_admissions(turn_id) ON DELETE CASCADE,
      run_attempt_id TEXT NOT NULL,
      entries JSONB NOT NULL CHECK (jsonb_typeof(entries) = 'array' AND jsonb_array_length(entries) <= 128)
    )`,
  ],
};
