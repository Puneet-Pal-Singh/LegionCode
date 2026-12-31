import type { SqlMigration } from "./types.js";

export const hostedWorkerMessagesMigration: SqlMigration = {
  id: "0061_hosted_worker_messages",
  description: "Bound private updates waiting for the next hosted worker generation",
  statements: [
    `ALTER TABLE hosted_workers ADD COLUMN idle_messages JSONB NOT NULL DEFAULT '[]'
      CHECK (jsonb_typeof(idle_messages) = 'array' AND jsonb_array_length(idle_messages) <= 4)`,
  ],
};
