import type { SqlMigration } from "./types.js";

export const antigravityConfiguredInstancesMigration: SqlMigration = {
  id: "0047_antigravity_configured_instances",
  description: "Permit persisted Antigravity account configuration",
  statements: [
    `ALTER TABLE harness_configured_instances
      DROP CONSTRAINT harness_configured_instances_harness_check,
      ADD CONSTRAINT harness_configured_instances_harness_check
      CHECK (harness IN ('codex', 'claude', 'opencode', 'antigravity'))`,
  ],
};
