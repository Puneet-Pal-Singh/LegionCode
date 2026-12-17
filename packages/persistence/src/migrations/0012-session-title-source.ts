import type { SqlMigration } from "./types.js";

export const sessionTitleSourceMigration: SqlMigration = {
  id: "0012_session_title_source",
  description: "Add title_source column to sessions table for tracking auto-generated vs user-renamed titles",
  statements: [
    `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS title_source TEXT`,
  ],
};
