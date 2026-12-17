import type { SqlMigration } from "./types.js";

export const cloudInvitationsMigration: SqlMigration = {
  id: "0049_cloud_invitations",
  description: "Pin GitHub invitations to their original LegionCode owners",
  statements: [
    `CREATE TABLE IF NOT EXISTS cloud_invitations (
      login TEXT PRIMARY KEY,
      github_subject TEXT NOT NULL UNIQUE,
      user_id UUID NOT NULL REFERENCES users(id),
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
  ],
};
