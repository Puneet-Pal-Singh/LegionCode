import type { SqlMigration } from "./types.js";

export const hostedReviewedPublicationsMigration: SqlMigration = {
  id: "0055_hosted_reviewed_publications",
  description: "Store hosted reviewed publication locators for admitted turns",
  statements: [
    `
      CREATE TABLE IF NOT EXISTS hosted_reviewed_publications (
        turn_id TEXT PRIMARY KEY REFERENCES canonical_turn_admissions(turn_id) ON DELETE CASCADE,
        locator_json JSONB NOT NULL CHECK (jsonb_typeof(locator_json) = 'object'),
        pull_request_number BIGINT CHECK (pull_request_number BETWEEN 1 AND 9007199254740991)
      )
    `,
  ],
};
