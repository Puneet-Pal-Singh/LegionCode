import type { SqlMigration } from "./types.js";

export const reviewedHandoffsMigration: SqlMigration = {
  id: "0057_reviewed_handoffs",
  description: "Store explicitly shared read-only handoff messages by account and workspace",
  statements: [
    `CREATE TABLE reviewed_handoffs (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      messages JSONB NOT NULL CHECK (
        jsonb_typeof(messages) = 'array' AND jsonb_array_length(messages) BETWEEN 1 AND 64
        AND octet_length(messages::text) <= 32768
      ),
      PRIMARY KEY (user_id, workspace_id, id)
    )`,
  ],
};
