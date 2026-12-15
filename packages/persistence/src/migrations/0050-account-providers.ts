import type { SqlMigration } from "./types.js";

export const accountProvidersMigration: SqlMigration = {
  id: "0050_account_providers",
  description: "Resolve sign-in by provider subject, allow shared contact emails",
  statements: [
    "DROP INDEX IF EXISTS users_primary_email_idx",
    "CREATE INDEX IF NOT EXISTS users_email_idx ON users(primary_email)",
    "CREATE UNIQUE INDEX IF NOT EXISTS accounts_user_provider_idx ON accounts(user_id, provider)",
  ],
};
