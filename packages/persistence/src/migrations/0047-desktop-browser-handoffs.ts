import type { SqlMigration } from "./types.js";

export const desktopBrowserHandoffsMigration: SqlMigration = {
  id: "0047_desktop_browser_handoffs",
  description: "Persist short-lived browser approval for Desktop sessions",
  statements: [
    `
      CREATE TABLE desktop_browser_handoffs (
        request_id TEXT PRIMARY KEY,
        browser_binding_hash TEXT NOT NULL,
        callback_url TEXT NOT NULL,
        desktop_state TEXT NOT NULL,
        desktop_challenge TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        source_session_id UUID REFERENCES auth_sessions(id) ON DELETE CASCADE,
        handoff_code_hash TEXT UNIQUE,
        CHECK ((source_session_id IS NULL) = (handoff_code_hash IS NULL))
      )
    `,
    "CREATE INDEX desktop_browser_handoffs_expires_at_idx ON desktop_browser_handoffs (expires_at)",
  ],
};
