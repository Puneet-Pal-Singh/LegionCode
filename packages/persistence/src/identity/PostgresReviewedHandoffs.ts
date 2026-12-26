import type { SqlClient } from "../sql.js";

type ReviewedHandoffAction =
  | { action: "list" }
  | { action: "delete"; id: string }
  | { action: "save"; id: string; messages: readonly { role: "user" | "assistant"; text: string }[] };

export class PostgresReviewedHandoffs {
  constructor(private readonly client: SqlClient) {}

  async apply(userId: string, workspaceId: string, request: ReviewedHandoffAction) {
    return this.client.transaction(async client => {
      const scope = [userId, workspaceId];
      // Serialize changes to enforce the per-workspace cap and keep ownership
      // stable until the resulting list has been read.
      const workspace = await client.query(
        `SELECT 1 FROM workspaces WHERE user_id = $1 AND id = $2 AND status = 'active'
         ${request.action === "list" ? "FOR SHARE" : "FOR NO KEY UPDATE"}`, scope,
      );
      if (!workspace.rowCount) return { status: "missing" } as const;
      if (request.action === "save") {
        const params = [...scope, request.id, JSON.stringify(request.messages)];
        const existing = await client.query<{ matches: boolean }>(
          `SELECT messages = $4::jsonb AS matches FROM reviewed_handoffs
           WHERE user_id = $1 AND workspace_id = $2 AND id = $3`, params,
        );
        if (existing.rows[0]) {
          if (!existing.rows[0].matches) return { status: "conflict" } as const;
        } else {
          const saved = await client.query(
            `INSERT INTO reviewed_handoffs (user_id, workspace_id, id, messages)
             SELECT $1::uuid, $2::uuid, $3::uuid, $4::jsonb
             WHERE (SELECT count(*) FROM reviewed_handoffs WHERE user_id = $1 AND workspace_id = $2) < 10`,
            params,
          );
          if (!saved.rowCount) return { status: "full" } as const;
        }
      } else if (request.action === "delete") {
        await client.query(
          "DELETE FROM reviewed_handoffs WHERE user_id = $1 AND workspace_id = $2 AND id = $3",
          [...scope, request.id],
        );
      }
      const result = await client.query<{ id: string; messages: unknown; created_at: Date | string }>(
        `SELECT id, messages, created_at FROM reviewed_handoffs
         WHERE user_id = $1 AND workspace_id = $2 ORDER BY created_at DESC, id`, scope,
      );
      const items = result.rows.map(({ id, messages, created_at }) => ({
        id, workspaceId, messages, createdAt: new Date(created_at).toISOString(),
      }));
      return { status: "ok", items } as const;
    });
  }
}
