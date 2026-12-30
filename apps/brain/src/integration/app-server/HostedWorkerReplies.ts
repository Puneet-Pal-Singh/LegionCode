import type { WorkerRepliesRequest, WorkerRepliesResponse } from "@legioncode/app-server/protocol";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { runIdFromTurnId } from "@repo/platform-protocol";
import { sanitizeLogText } from "../../core/security/LogSanitizer";
import { withBrainPersistenceRepository } from "../../services/persistence/BrainPersistenceRepositoryFactory";
import type { Env } from "../../types/ai";
import { resolveHostedResourceScope } from "./HostedResourceScope";

// A result may precede the parent's acknowledgement. Completion belongs to
// the exact observed worker generation, independently of mailbox claim state.
export async function readWorkerReplies(
  request: Request, env: Env, userId: string, params: WorkerRepliesRequest,
): Promise<WorkerRepliesResponse> {
  const { turnId, runAttemptId, delegationId, childTurnIds } = params;
  const runId = runIdFromTurnId(turnId);
  const scope = await resolveHostedResourceScope(request, env, userId, crypto.randomUUID(), runId);
  request.signal.throwIfAborted();
  const { rows } = await withBrainPersistenceRepository(env, undefined, client => client, client =>
    client.query(`SELECT entry->>'childTurnId' AS generation, entry->>'content' AS reply,
        entry->>'state' AS delivery, entry->>'truncated' AS truncated
      FROM canonical_turn_admissions a
      JOIN sessions s ON s.id=a.session_id AND s.user_id=$1 AND s.thread_id=a.thread_id
      JOIN runs r ON r.id=a.run_id AND r.session_id=s.id AND r.user_id=s.user_id
      JOIN private_worker_deliveries d ON d.turn_id=a.turn_id AND d.run_attempt_id=a.run_attempt_id
      CROSS JOIN LATERAL jsonb_array_elements(d.entries) entry
      WHERE a.workspace_id=$2 AND a.run_id=$3 AND a.turn_id=$4 AND a.run_attempt_id=$5
        AND s.workspace_id::text=a.workspace_id AND (r.workspace_id IS NULL OR r.workspace_id::text=a.workspace_id)
        AND a.admission_state='admitted' AND s.archived_at IS NULL
        AND entry->>'workerId'=$6 AND entry->>'childTurnId' IN (SELECT jsonb_array_elements_text($7::jsonb))
        AND entry->>'kind'='result' AND entry->>'messageId'='final'
        AND jsonb_typeof(entry->'content')='string' AND length(entry->>'content') BETWEEN 1 AND 16384
        AND EXISTS (SELECT 1 FROM canonical_lifecycle_events e
          WHERE e.turn_id=a.turn_id AND e.run_attempt_id=a.run_attempt_id AND e.thread_id=a.thread_id
            AND e.event_type='delegation.observed' AND e.event_json->'payload'->>'provider'='native'
            AND e.event_json->'payload'->>'delegationId'=$6
            AND e.event_json->'payload'->>'childTurnId'=entry->>'childTurnId'
            AND e.event_json->'payload'->>'status'='completed')
      LIMIT 17`, [userId, scope.workspaceId, runId, turnId, runAttemptId, delegationId, JSON.stringify(childTurnIds)]));
  const remaining = new Set(childTurnIds);
  const replies = rows.map(({ generation, reply, delivery, truncated }) => {
    if (typeof generation !== "string" || !remaining.delete(generation) || typeof reply !== "string") {
      throw new AppServerOperationError(500, "server_unavailable", "Invalid worker reply");
    }
    const text = sanitizeLogText(reply)
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[REDACTED]")
      .replace(/^.*(?:authorization|cookie|credential|password|secret|token|(?:api|access)[_-]?key)["']?\s*[:=].*$/gim, "[REDACTED]");
    return { childTurnId: generation, text, truncated: truncated === "true",
      unconfirmed: delivery !== "accepted" && delivery !== "retained" };
  });
  return { turnId, runAttemptId, delegationId, replies };
}
