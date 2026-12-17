import type { SqlMigration } from "./types.js";

export const sessionActivityReviewMigration: SqlMigration = {
  id: "0047_session_activity_review",
  description: "Persist the hosted session owner's reviewed terminal turn",
  statements: [
    `ALTER TABLE sessions
      ADD COLUMN activity_review_turn_id TEXT,
      ADD COLUMN activity_review_settled_at TIMESTAMPTZ,
      ADD CONSTRAINT sessions_activity_review_pair_check CHECK (
        (activity_review_turn_id IS NULL) = (activity_review_settled_at IS NULL)
      )`,
  ],
};
