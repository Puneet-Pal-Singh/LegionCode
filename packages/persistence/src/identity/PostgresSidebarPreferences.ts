import type { SqlClient } from "../sql.js";

export class PostgresSidebarPreferences {
  constructor(private readonly client: SqlClient) {}

  async read(owner: string) {
    const result = await this.client.query<{ revision: number; preferences: unknown }>(
      "SELECT revision, preferences FROM sidebar_preferences WHERE user_id = $1", [owner],
    );
    return result.rows[0];
  }

  /** A stale writer cannot recreate a missing document or overwrite a newer layout. */
  async save(owner: string, revision: number, preferences: object) {
    const values = [owner, JSON.stringify(preferences)];
    const result = revision === 0
      ? await this.client.query(
        "INSERT INTO sidebar_preferences (user_id, revision, preferences) VALUES ($1, 1, $2::jsonb) ON CONFLICT DO NOTHING",
        values,
      )
      : await this.client.query(
        "UPDATE sidebar_preferences SET revision = revision + 1, preferences = $2::jsonb WHERE user_id = $1 AND revision = $3",
        [...values, revision],
      );
    return result.rowCount === 1;
  }
}
