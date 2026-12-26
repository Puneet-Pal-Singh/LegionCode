import type { SqlMigration } from "./types.js";

export const sidebarPreferencesMigration: SqlMigration = {
  id: "0056_sidebar_preferences",
  description: "Store versioned sidebar organization per Cloud account",
  statements: [
    `CREATE TABLE sidebar_preferences (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK (revision > 0),
      preferences JSONB NOT NULL CHECK (jsonb_typeof(preferences) = 'object')
    )`,
  ],
};
