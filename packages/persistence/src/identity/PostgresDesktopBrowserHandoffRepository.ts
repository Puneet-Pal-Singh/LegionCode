import type { SqlClient, SqlRow } from "../sql.js";

interface NewDesktopBrowserHandoff {
  requestId: string;
  browserBindingHash: string;
  callbackUrl: string;
  state: string;
  challenge: string;
  expiresAt: string;
}

interface ApprovedHandoffRow extends SqlRow {
  callback_url: string;
  desktop_state: string;
}

interface DesktopBrowserHandoffApproval {
  requestId: string;
  browserBindingHash: string;
  browserSessionHash: string;
  expectedUserId: string;
  codeHash: string;
  codeExpiresAt: string;
}

interface DesktopBrowserHandoffRedemption {
  codeHash: string;
  challenge: string;
  sessionHash: string;
  sessionExpiresAt: string;
}

export class PostgresDesktopBrowserHandoffRepository {
  constructor(private readonly client: SqlClient) {}

  async start(input: NewDesktopBrowserHandoff): Promise<void> {
    await this.client.query(
      `
        WITH cleanup AS (
          DELETE FROM desktop_browser_handoffs
          WHERE request_id IN (
            SELECT request_id
            FROM desktop_browser_handoffs
            WHERE expires_at <= now()
            ORDER BY expires_at
            LIMIT 100
            FOR UPDATE SKIP LOCKED
          )
        )
        INSERT INTO desktop_browser_handoffs (
          request_id, browser_binding_hash, callback_url,
          desktop_state, desktop_challenge, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        input.requestId,
        input.browserBindingHash,
        input.callbackUrl,
        input.state,
        input.challenge,
        input.expiresAt,
      ],
    );
  }

  async isPending(requestId: string, browserBindingHash: string): Promise<boolean> {
    const result = await this.client.query(
      `
        SELECT 1 FROM desktop_browser_handoffs
        WHERE request_id = $1
          AND browser_binding_hash = $2
          AND handoff_code_hash IS NULL
          AND expires_at > now()
      `,
      [requestId, browserBindingHash],
    );
    return result.rowCount === 1;
  }

  async approve(input: DesktopBrowserHandoffApproval): Promise<ApprovedHandoffRow | null> {
    const result = await this.client.query<ApprovedHandoffRow>(
      `
        UPDATE desktop_browser_handoffs handoff
        SET source_session_id = source.id,
            handoff_code_hash = $5,
            expires_at = LEAST(handoff.expires_at, $6::timestamptz)
        FROM auth_sessions source
        WHERE handoff.request_id = $1
          AND handoff.browser_binding_hash = $2
          AND source.session_hash = $3
          AND source.user_id::text = $4
          AND source.revoked_at IS NULL
          AND source.expires_at > now()
          AND handoff.handoff_code_hash IS NULL
          AND handoff.expires_at > now()
        RETURNING handoff.callback_url, handoff.desktop_state
      `,
      [
        input.requestId,
        input.browserBindingHash,
        input.browserSessionHash,
        input.expectedUserId,
        input.codeHash,
        input.codeExpiresAt,
      ],
    );
    return result.rows[0] ?? null;
  }

  async redeem(input: DesktopBrowserHandoffRedemption): Promise<boolean> {
    const result = await this.client.query(
      `
        WITH active_source AS (
          SELECT source.id, source.user_id
          FROM auth_sessions source
          JOIN desktop_browser_handoffs handoff ON handoff.source_session_id = source.id
          WHERE handoff.handoff_code_hash = $1
            AND handoff.desktop_challenge = $2
            AND source.revoked_at IS NULL
            AND source.expires_at > now()
          FOR SHARE OF source
        ), consumed AS (
          DELETE FROM desktop_browser_handoffs handoff
          USING active_source
          WHERE handoff.handoff_code_hash = $1
            AND handoff.desktop_challenge = $2
            AND handoff.expires_at > now()
            AND handoff.source_session_id = active_source.id
          RETURNING active_source.user_id
        )
        INSERT INTO auth_sessions (user_id, session_hash, expires_at, last_seen_at)
        SELECT user_id, $3, $4, now()
        FROM consumed
      `,
      [input.codeHash, input.challenge, input.sessionHash, input.sessionExpiresAt],
    );
    return result.rowCount === 1;
  }
}
