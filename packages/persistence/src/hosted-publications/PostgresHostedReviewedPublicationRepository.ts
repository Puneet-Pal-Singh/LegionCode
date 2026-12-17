import { z } from "zod";
import type { SqlClient } from "../sql.js";

const reference = z.string().min(1).max(256);
const sha256 = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const sha1 = z.string().regex(/^[a-f0-9]{40}(?![\s\S])/u);
const positiveId = z.number().int().safe().positive();

export const HostedReviewedPublicationLocatorSchema = z.object({
  operationId: sha256,
  artifactId: z.string().regex(/^art_[a-f0-9]{64}(?![\s\S])/u),
  artifactSha256: sha256,
  commitSha: sha1,
  target: z.object({
    owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u),
    name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u)
      .refine((name) => name !== "." && name !== ".."),
    accountId: positiveId,
    repositoryId: positiveId,
  }).strict(),
  base: z.object({ branch: z.string().min(1).max(240), sha: sha1 }).strict(),
}).strict();
export type HostedReviewedPublicationLocator = z.infer<typeof HostedReviewedPublicationLocatorSchema>;

export const HostedReviewedPublicationScopeSchema = z.object({
  userId: reference,
  sessionId: reference,
  turnId: reference,
  threadId: reference,
  workspaceId: reference,
  runAttemptId: reference,
}).strict();
export type HostedReviewedPublicationScope = z.infer<typeof HostedReviewedPublicationScopeSchema>;

export const HostedReviewedPublicationRecordSchema = z.object({
  locator: HostedReviewedPublicationLocatorSchema,
  pullRequestNumber: positiveId.nullable(),
}).strict();
export type HostedReviewedPublicationRecord = z.infer<typeof HostedReviewedPublicationRecordSchema>;

const sessionRecordSchema = HostedReviewedPublicationRecordSchema.extend({
  scope: HostedReviewedPublicationScopeSchema,
});
export type HostedReviewedPublicationSessionRecord = z.infer<typeof sessionRecordSchema>;

export class PostgresHostedReviewedPublicationRepository {
  constructor(private readonly client: SqlClient) {}

  async reserve(scope: HostedReviewedPublicationScope, locator: HostedReviewedPublicationLocator): Promise<boolean> {
    const result = await this.client.query(RESERVE_SQL, [
      ...scopeParameters(scope), JSON.stringify(HostedReviewedPublicationLocatorSchema.parse(locator)),
    ]);
    return result.rowCount === 1;
  }

  async recordPullRequest(
    scope: HostedReviewedPublicationScope,
    locator: HostedReviewedPublicationLocator,
    number: number,
  ): Promise<boolean> {
    const result = await this.client.query(RECORD_PULL_REQUEST_SQL, [
      ...scopeParameters(scope), JSON.stringify(HostedReviewedPublicationLocatorSchema.parse(locator)), positiveId.parse(number),
    ]);
    return result.rowCount === 1;
  }

  async listForSession(userId: string, sessionId: string): Promise<HostedReviewedPublicationSessionRecord[]> {
    const result = await this.client.query(LIST_FOR_SESSION_SQL, [reference.parse(userId), reference.parse(sessionId)]);
    return result.rows.map((row) => sessionRecordSchema.parse(row));
  }
}

function scopeParameters(scope: HostedReviewedPublicationScope): readonly string[] {
  const { userId, sessionId, turnId, threadId, workspaceId, runAttemptId } = HostedReviewedPublicationScopeSchema.parse(scope);
  return [userId, sessionId, turnId, threadId, workspaceId, runAttemptId];
}

const OWNED_SETTLED_ADMISSION_SQL = `
  s.user_id = $1 AND a.session_id = $2
  AND a.admission_state = 'admitted' AND a.execution_state = 'settled'
`;

const EXACT_ADMITTED_TURN_FROM_SQL = `
  FROM canonical_turn_admissions a
  JOIN sessions s ON s.id = a.session_id
  WHERE ${OWNED_SETTLED_ADMISSION_SQL} AND a.turn_id = $3
    AND a.thread_id = $4 AND a.workspace_id = $5 AND a.run_attempt_id = $6
`;

// The conflict update admits an exact replay even when an equivalent reserve
// commits after this statement's snapshot. It never modifies the PR number.
const RESERVE_SQL = `
  INSERT INTO hosted_reviewed_publications AS publication (turn_id, locator_json)
  SELECT a.turn_id, $7::jsonb
  ${EXACT_ADMITTED_TURN_FROM_SQL}
  ON CONFLICT (turn_id) DO UPDATE SET locator_json = publication.locator_json
  WHERE publication.locator_json = EXCLUDED.locator_json
  RETURNING turn_id
`;

const RECORD_PULL_REQUEST_SQL = `
  UPDATE hosted_reviewed_publications AS publication
  SET pull_request_number = $8
  FROM (SELECT a.turn_id ${EXACT_ADMITTED_TURN_FROM_SQL}) admitted
  WHERE publication.turn_id = admitted.turn_id AND publication.locator_json = $7::jsonb
    AND (publication.pull_request_number IS NULL OR publication.pull_request_number = $8)
  RETURNING publication.turn_id
`;

const LIST_FOR_SESSION_SQL = `
  SELECT jsonb_build_object(
    'userId', s.user_id, 'sessionId', a.session_id, 'turnId', a.turn_id,
    'threadId', a.thread_id, 'workspaceId', a.workspace_id, 'runAttemptId', a.run_attempt_id
  ) AS scope, publication.locator_json AS locator, to_jsonb(publication.pull_request_number) AS "pullRequestNumber"
  FROM canonical_turn_admissions a
  JOIN sessions s ON s.id = a.session_id
  JOIN hosted_reviewed_publications publication ON publication.turn_id = a.turn_id
  WHERE ${OWNED_SETTLED_ADMISSION_SQL}
  ORDER BY a.admission_order DESC NULLS LAST, a.turn_id DESC
  LIMIT 50
`;
