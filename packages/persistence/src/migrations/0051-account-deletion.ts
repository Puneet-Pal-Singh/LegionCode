import type { SqlMigration } from "./types.js";

export const accountDeletionMigration: SqlMigration = {
  id: "0051_account_deletion",
  description: "Reserve retired invitations and queue account-owned artifact cleanup",
  statements: [
    "ALTER TABLE cloud_invitations ALTER COLUMN user_id DROP NOT NULL",
    // Preserve uniqueness across live identities and retired hashes. A recycled
    // GitHub login must never inherit another person's invitation.
    ...["login", "github_subject"].map(column =>
      `CREATE UNIQUE INDEX cloud_invitations_${column}_reservation
       ON cloud_invitations ((CASE WHEN user_id IS NULL THEN ${column}
         ELSE encode(digest(${column}, 'sha256'), 'hex') END))`),
    `CREATE TABLE account_artifact_cleanup (
       owner_id UUID NOT NULL,
       artifact_id TEXT NOT NULL DEFAULT '',
       queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
       PRIMARY KEY (owner_id, artifact_id)
     )`,
  ],
};
