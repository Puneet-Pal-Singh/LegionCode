import type { ThreadId, WorkspaceId } from "@repo/platform-protocol";
import type { SqlClient, SqlRow } from "../sql.js";

export interface MatchingInChatApprovalGrantQuery {
  readonly threadId: ThreadId;
  readonly workspaceId: WorkspaceId;
  readonly matcherKey: string;
  readonly workspaceEditKey?: string;
  readonly userId: string;
  readonly validAfter: string;
}

function grantParameters(input: MatchingInChatApprovalGrantQuery) {
  return [input.threadId, input.workspaceId, input.matcherKey, input.userId, input.validAfter, input.workspaceEditKey ?? null];
}

interface GrantResultRow extends SqlRow {
  readonly granted?: boolean;
}

/** Reads reusable approvals from the canonical lifecycle event stream. */
export class PostgresLifecycleApprovalGrantReader {
  constructor(private readonly client: SqlClient) {}

  async matchingDecisionMs(input: MatchingInChatApprovalGrantQuery): Promise<number | null> {
    const result = await this.client.query<{ decided_ms: number | null }>(
      `SELECT floor(extract(epoch FROM max(decided.created_at)) * 1000)::double precision AS decided_ms
       ${MATCHING_GRANT_FROM_SQL}`,
      grantParameters(input),
    );
    const at = result.rows[0]?.decided_ms;
    return typeof at === "number" && Number.isSafeInteger(at) && at > 0 ? at : null;
  }

  async hasMatchingInChatGrant(
    input: MatchingInChatApprovalGrantQuery,
  ): Promise<boolean> {
    const result = await this.client.query<GrantResultRow>(
      HAS_MATCHING_IN_CHAT_GRANT_SQL,
      grantParameters(input),
    );
    return result.rows[0]?.granted === true;
  }
}

const MATCHING_GRANT_FROM_SQL = `
    FROM canonical_lifecycle_events AS requested
    JOIN canonical_lifecycle_events AS decided
      ON decided.thread_id = requested.thread_id
      AND decided.turn_id = requested.turn_id
      AND decided.run_attempt_id = requested.run_attempt_id
      AND decided.sequence > requested.sequence
      AND decided.event_json->>'itemId' = requested.event_json->>'itemId'
      AND decided.event_json #>> '{producer,id}' = requested.event_json #>> '{producer,id}'
      AND decided.event_json->>'approvalId' = requested.event_json->>'approvalId'
    WHERE requested.thread_id = $1
      AND requested.event_type = 'approval.requested'
      AND decided.event_type = 'approval.decided'
      AND (
        (decided.event_json #>> '{payload,grantScope}' = 'matching_in_chat'
          AND requested.event_json #> '{payload,options}' @> '[{"id":"allow_matching_in_chat"}]'::jsonb
          AND requested.event_json #> '{payload,metadata,grantResourceKeys}' @> jsonb_build_array($3::text))
        OR (decided.event_json #>> '{payload,grantScope}' = 'workspace_edits_in_chat'
          AND requested.event_json #> '{payload,options}' @> '[{"id":"allow_workspace_edits_in_chat"}]'::jsonb
          AND requested.event_json #>> '{payload,metadata,grantWorkspaceEditKey}' = $6)
      )
      AND decided.event_json #>> '{payload,decidedBy}' = $4
      AND decided.created_at BETWEEN $5::timestamptz AND CURRENT_TIMESTAMP
      AND requested.event_json #>> '{payload,metadata,grantWorkspaceId}' = $2
      AND decided.event_json #>> '{payload,status}' = 'approved'
`;

export const HAS_MATCHING_IN_CHAT_GRANT_SQL = `SELECT EXISTS (SELECT 1 ${MATCHING_GRANT_FROM_SQL}) AS granted`;
