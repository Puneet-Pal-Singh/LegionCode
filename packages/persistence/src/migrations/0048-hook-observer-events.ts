import type { SqlMigration } from "./types.js";

export const hookObserverEventsMigration: SqlMigration = {
  id: "0048_hook_observer_events",
  description: "Allow workspace hooks for tool and compaction events",
  statements: [
    `ALTER TABLE hook_definitions
      DROP CONSTRAINT hook_definitions_event_name_check,
      ADD CONSTRAINT hook_definitions_event_name_check
        CHECK (event_name IN ('SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'PreToolUse', 'PostToolUse', 'PreCompact', 'PostCompact'))`,
  ],
};
