import type { SqlClient, SqlRow } from "../sql.js";
import { TurnIdSchema } from "@repo/platform-protocol";
import type {
  AcknowledgeSessionReadReceiptInput,
  SessionActivityReview,
  SessionReadReceipt,
  SessionReadState,
  SessionReadStateOptions,
  SessionReadReceiptRepository,
  SessionTerminalTurn,
  SetSessionActivityReviewInput,
} from "./types.js";
import { SessionReadReceiptError } from "./types.js";

interface ReadStateRow extends SqlRow {
  session_id: string;
  last_terminal_turn_id: string | null;
  last_acknowledged_terminal_turn_id: string | null;
  acknowledged_at: string | Date | null;
  last_terminal_finished_at: string | Date | null;
  last_terminal_event_type: TerminalEventType | null;
  activity_review_turn_id: string | null;
  activity_review_settled_at: string | Date | null;
}

interface ActivityReviewRow extends SqlRow {
  activity_review_turn_id: string | null;
  activity_review_settled_at: string | Date | null;
}

interface ActivityReviewSessionRow extends SqlRow {
  current_turn_id: string | null;
  active_run_id: string | null;
  archived_at: string | Date | null;
}

interface ReceiptRow extends SqlRow {
  session_id: string;
  viewer_id: string;
  last_acknowledged_terminal_turn_id: string;
  acknowledged_at: string | Date;
}

export class PostgresSessionReadReceiptRepository implements SessionReadReceiptRepository {
  constructor(private readonly client: SqlClient) {}

  async listReadStates(
    viewerId: string,
    sessionIds: readonly string[],
    { includeActivity = false }: SessionReadStateOptions = {},
  ): Promise<SessionReadState[]> {
    if (sessionIds.length === 0) return [];
    const statement = includeActivity ? LIST_ACTIVITY_READ_STATES_SQL : LIST_READ_STATES_SQL;
    const result = await this.client.query<ReadStateRow>(statement, [viewerId, [...sessionIds]]);
    return result.rows.map((row) => {
      const lastTerminalTurnId = row.last_terminal_turn_id === null ? null : TurnIdSchema.parse(row.last_terminal_turn_id);
      return {
        sessionId: row.session_id,
        lastTerminalTurnId,
        lastAcknowledgedTerminalTurnId: row.last_acknowledged_terminal_turn_id === null ? null : TurnIdSchema.parse(row.last_acknowledged_terminal_turn_id),
        acknowledgedAt: row.acknowledged_at === null ? null : toIsoString(row.acknowledged_at),
        ...(includeActivity ? {
          lastTerminalTurn: lastTerminalTurnId && row.last_terminal_finished_at && row.last_terminal_event_type
            ? {
                turnId: lastTerminalTurnId,
                finishedAt: toIsoString(row.last_terminal_finished_at),
                outcome: TERMINAL_OUTCOMES[row.last_terminal_event_type],
              }
            : null,
          activityReview: mapActivityReview(row),
        } : {}),
      };
    });
  }

  async acknowledge(input: AcknowledgeSessionReadReceiptInput): Promise<SessionReadReceipt> {
    return await this.client.transaction(async (tx) => {
      const owned = await tx.query(LOCK_OWNED_SESSION_SQL, [input.sessionId, input.viewerId]);
      if (owned.rows.length === 0) {
        throw new SessionReadReceiptError("session_not_found", "Session not found");
      }
      const current = await tx.query<{ turn_id: string } & SqlRow>(LATEST_TERMINAL_TURN_SQL, [input.sessionId]);
      if (current.rows[0]?.turn_id !== input.terminalTurnId) {
        throw new SessionReadReceiptError("stale_terminal_turn", "Acknowledgement does not match the latest terminal turn");
      }
      const result = await tx.query<ReceiptRow>(UPSERT_SESSION_RECEIPT_SQL, [
        input.sessionId,
        input.viewerId,
        input.terminalTurnId,
        input.acknowledgedAt,
      ]);
      const row = result.rows[0];
      if (!row) throw new SessionReadReceiptError("stale_terminal_turn", "Acknowledgement does not match the latest terminal turn");
      return {
        sessionId: row.session_id,
        viewerId: row.viewer_id,
        lastAcknowledgedTerminalTurnId: TurnIdSchema.parse(row.last_acknowledged_terminal_turn_id),
        acknowledgedAt: toIsoString(row.acknowledged_at),
      };
    });
  }

  async setActivityReview(input: SetSessionActivityReviewInput): Promise<SessionActivityReview | null> {
    return await this.client.transaction(async (tx) => {
      // Admission and terminal projection take the same session lock.
      const owned = await tx.query<ActivityReviewSessionRow>(LOCK_OWNED_SESSION_SQL, [input.sessionId, input.viewerId]);
      const session = owned.rows[0];
      if (!session) {
        throw new SessionReadReceiptError("session_not_found", "Session not found");
      }
      if (session.active_run_id !== null || session.archived_at !== null || session.current_turn_id !== input.terminalTurnId) {
        throw staleActivityReview();
      }
      const terminal = await tx.query<{ turn_id: string } & SqlRow>(LATEST_TERMINAL_TURN_SQL, [input.sessionId]);
      if (terminal.rows[0]?.turn_id !== input.terminalTurnId) throw staleActivityReview();
      const result = await tx.query<ActivityReviewRow>(UPDATE_ACTIVITY_REVIEW_SQL, [
        input.sessionId,
        input.viewerId,
        input.terminalTurnId,
        input.settled,
        input.settledAt,
      ]);
      const row = result.rows[0];
      if (!row) throw staleActivityReview();
      return mapActivityReview(row);
    });
  }
}

function staleActivityReview(): SessionReadReceiptError {
  return new SessionReadReceiptError("stale_terminal_turn", "Activity review no longer matches the latest finished turn");
}

function mapActivityReview(row: ActivityReviewRow): SessionActivityReview | null {
  const turnId = row.activity_review_turn_id;
  const settledAt = row.activity_review_settled_at;
  return turnId && settledAt
    ? { turnId: TurnIdSchema.parse(turnId), settledAt: toIsoString(settledAt) }
    : null;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const TERMINAL_OUTCOMES = {
  "turn.completed": "completed",
  "turn.failed": "failed",
  "turn.interrupted": "stopped",
} satisfies Record<string, SessionTerminalTurn["outcome"]>;

type TerminalEventType = keyof typeof TERMINAL_OUTCOMES;
const TERMINAL_EVENT_TYPES = Object.keys(TERMINAL_OUTCOMES).map((eventType) => `'${eventType}'`).join(", ");

const LATEST_SESSION_TERMINAL_SQL = `
  SELECT admission.turn_id, event.event_type, event.created_at
  FROM canonical_turn_admissions admission
  JOIN canonical_lifecycle_events event
    ON event.thread_id = admission.thread_id
   AND event.turn_id = admission.turn_id
   AND event.run_attempt_id = admission.run_attempt_id
   AND event.event_type IN (${TERMINAL_EVENT_TYPES})
  WHERE admission.session_id = session.id
    AND admission.thread_id = session.thread_id
    AND admission.admission_state = 'admitted'
    AND admission.admission_order IS NOT NULL
  ORDER BY admission.admission_order DESC, event.sequence DESC
  LIMIT 1
`;

const LATEST_TERMINAL_TURN_SQL = `
  SELECT terminal.turn_id
  FROM sessions session
  JOIN LATERAL (${LATEST_SESSION_TERMINAL_SQL}) terminal ON TRUE
  WHERE session.id = $1
`;

function listReadStatesSql(includeActivity: boolean): string {
  return `
    SELECT session.id AS session_id,
      terminal.turn_id AS last_terminal_turn_id,
      receipt.last_acknowledged_terminal_turn_id,
      receipt.acknowledged_at
      ${includeActivity ? `, terminal.event_type AS last_terminal_event_type,
        terminal.created_at AS last_terminal_finished_at,
        review.activity_review_turn_id, review.activity_review_settled_at` : ""}
    FROM sessions session
    LEFT JOIN LATERAL (${LATEST_SESSION_TERMINAL_SQL}) terminal ON TRUE
    ${includeActivity ? `LEFT JOIN LATERAL (
      SELECT session.activity_review_turn_id, session.activity_review_settled_at
      WHERE session.activity_review_turn_id = terminal.turn_id
        AND session.current_turn_id = terminal.turn_id
        AND session.active_run_id IS NULL
    ) review ON TRUE` : ""}
    LEFT JOIN thread_read_receipts receipt
      ON receipt.session_id = session.id AND receipt.viewer_id = $1::uuid::text
    WHERE session.user_id = $1::uuid AND session.id = ANY($2::uuid[])
  `;
}

const LIST_READ_STATES_SQL = listReadStatesSql(false);
const LIST_ACTIVITY_READ_STATES_SQL = listReadStatesSql(true);

const LOCK_OWNED_SESSION_SQL = `
  SELECT current_turn_id, active_run_id, archived_at
  FROM sessions
  WHERE id = $1 AND user_id = $2::uuid
  FOR UPDATE
`;

const UPDATE_ACTIVITY_REVIEW_SQL = `
  UPDATE sessions
  SET activity_review_turn_id = CASE WHEN $4::boolean THEN $3::text ELSE NULL END,
      activity_review_settled_at = CASE
        WHEN NOT $4::boolean THEN NULL
        WHEN activity_review_turn_id = $3::text THEN activity_review_settled_at
        ELSE $5::timestamptz
      END
  WHERE id = $1::uuid AND user_id = $2::uuid
    AND ($4::boolean OR activity_review_turn_id = $3::text OR activity_review_turn_id IS NULL)
  RETURNING activity_review_turn_id, activity_review_settled_at
`;

const UPSERT_SESSION_RECEIPT_SQL = `
  INSERT INTO thread_read_receipts
    (session_id, viewer_id, last_acknowledged_terminal_turn_id, acknowledged_at)
  VALUES ($1::uuid, ($2::uuid)::text, $3::text, $4::timestamptz)
  ON CONFLICT (session_id, viewer_id) DO UPDATE SET
    last_acknowledged_terminal_turn_id = EXCLUDED.last_acknowledged_terminal_turn_id,
    acknowledged_at = CASE
      WHEN thread_read_receipts.last_acknowledged_terminal_turn_id = EXCLUDED.last_acknowledged_terminal_turn_id
      THEN thread_read_receipts.acknowledged_at
      ELSE EXCLUDED.acknowledged_at
    END
  RETURNING session_id, viewer_id, last_acknowledged_terminal_turn_id, acknowledged_at
`;
