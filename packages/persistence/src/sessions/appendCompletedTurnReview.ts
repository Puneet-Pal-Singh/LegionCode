import type { SqlClient } from "../sql.js";
import { PostgresTurnAdmissionRepository } from "../turn-admissions/PostgresTurnAdmissionRepository.js";
import { PostgresTranscriptRepository } from "./PostgresTranscriptRepository.js";

/** Serialize with admission, edits and transcript sequence allocation. */
export async function appendCompletedTurnReview(client: SqlClient, input: {
  userId: string; workspaceId: string; sessionId: string; threadId: string;
  runId: string; turnId: string; runAttemptId: string;
  environmentId: string; teamRunId: string; generation: number; text: string;
}): Promise<void> {
  const { sessionId, userId, workspaceId, threadId, runId, turnId, runAttemptId } = input;
  await client.transaction(async tx => {
    const owner = await tx.query(`
      SELECT s.id FROM sessions s
      JOIN tasks t ON t.id = s.task_id AND t.user_id = s.user_id
      JOIN workspaces w ON w.id = s.workspace_id AND w.user_id = s.user_id
      JOIN runs r ON r.session_id = s.id AND r.user_id = s.user_id AND r.workspace_id = w.id
      WHERE s.id = $1 AND s.user_id = $2 AND s.workspace_id = $3 AND s.thread_id = $4
        AND s.archived_at IS NULL AND t.archived_at IS NULL AND t.status = 'active'
        AND w.status = 'active' AND r.id = $5 AND r.status = 'completed' AND r.mode = 'build'
      FOR UPDATE OF s FOR SHARE OF t, w, r`,
      [sessionId, userId, workspaceId, threadId, runId]);
    const stale = new Error("Review source is no longer available.");
    if (!owner.rows[0]) throw stale;

    // Use a fresh snapshot after acquiring the session lock. A later
    // admission may reuse the run, or revise this turn on a different run.
    const latest = await new PostgresTurnAdmissionRepository(tx).getBySessionAndRunId(sessionId, runId);
    if (latest?.turnId !== turnId || latest.runAttemptId !== runAttemptId || latest.userId !== userId ||
        latest.sessionId !== sessionId || latest.runId !== runId || latest.harnessSelection?.selection ||
        latest.threadId !== threadId || latest.workspaceId !== workspaceId ||
        (latest.harnessSelection && latest.harnessSelection.environmentId !== input.environmentId) ||
        latest.state !== "admitted" || latest.executionState !== "settled") throw stale;
    const terminal = await tx.query(`
      SELECT event_type, thread_id, run_attempt_id FROM canonical_lifecycle_events
      WHERE turn_id = $1 ORDER BY sequence DESC LIMIT 1`, [turnId]);
    const last = terminal.rows[0];
    if (last?.event_type !== "turn.completed" || last.thread_id !== threadId ||
        last.run_attempt_id !== runAttemptId) throw stale;
    const transcript = new PostgresTranscriptRepository(tx, undefined, true);
    const page = await transcript.listTranscript({ sessionId, userId, limit: 1 });
    if (!page.sessionFound || page.supersededTurnIds.includes(turnId)) throw stale;

    // Link to the original prompt without claiming a runtime item or final phase.
    await transcript.appendMessageToExistingSession({
      sessionId, runId, role: "assistant",
      dedupeKey: `team-review:${turnId}:${runAttemptId}:${input.teamRunId}:${input.generation}`,
      parts: [{ type: "text", content: { text: input.text, metadata: {
        canonicalIdentity: { threadId, turnId, runAttemptId },
        teamReview: { teamRunId: input.teamRunId, generation: input.generation, untrusted: true },
      } } }],
    });
  });
}
