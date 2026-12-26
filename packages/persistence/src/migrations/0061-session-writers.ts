import type { SqlMigration } from "./types.js";

export const sessionWritersMigration: SqlMigration = {
  id: "0061_session_writers",
  description: "Link independent hosted writer sessions for navigation and history",
  statements: [
    `CREATE TABLE session_writers (
      session_id UUID PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      parent_session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      target JSONB NOT NULL CHECK (jsonb_typeof(target) = 'object'),
      label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
      CHECK (session_id <> parent_session_id)
    )`,
    `CREATE INDEX session_writers_parent_idx ON session_writers (parent_session_id)`,
    `ALTER TABLE session_writers ENABLE ROW LEVEL SECURITY`,
    `REVOKE ALL ON session_writers FROM PUBLIC`,
  ],
};
