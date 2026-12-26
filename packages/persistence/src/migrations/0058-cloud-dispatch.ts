import type { SqlMigration } from "./types.js";

export const cloudDispatchMigration: SqlMigration = {
  id: "0058_cloud_dispatch",
  description: "Bind independent Cloud workers to account-scoped dispatch requests",
  statements: [
    `ALTER TABLE sessions ADD COLUMN cloud_dispatch JSONB
       CHECK (cloud_dispatch IS NULL OR (jsonb_typeof(cloud_dispatch) = 'object'
         AND cloud_dispatch ? 'requestId' AND octet_length(cloud_dispatch::text) <= 4096))`,
    `CREATE UNIQUE INDEX sessions_cloud_request
       ON sessions (user_id, (cloud_dispatch->>'requestId')) WHERE cloud_dispatch IS NOT NULL`,
    `CREATE UNIQUE INDEX sessions_cloud_proposal_worker
       ON sessions (user_id, (cloud_dispatch->'source'->>'id'), (cloud_dispatch->>'turnId'),
         (cloud_dispatch->>'attemptId'), (cloud_dispatch->>'proposalId'), (cloud_dispatch->>'worker'))
       WHERE cloud_dispatch ? 'proposalId'`,
  ],
};
