import type { SqlMigration } from "./types.js";

export const antigravityHarnessMigration: SqlMigration = {
  id: "0047_antigravity_harness",
  description: "Allow Antigravity instances in hosted agent connections",
  statements: [
    `ALTER TABLE harness_configured_instances
      DROP CONSTRAINT harness_configured_instances_harness_check,
      ADD CONSTRAINT harness_configured_instances_harness_check
        CHECK (harness IN ('codex', 'claude', 'opencode', 'antigravity'))`,
  ],
};
