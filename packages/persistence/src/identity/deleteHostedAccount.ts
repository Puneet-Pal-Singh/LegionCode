import type { SqlClient } from "../sql.js";

/** Called inside one transaction. Lock the owner before checking for new work
 * so concurrent session and run creation cannot race the account cascade. */
export async function deleteHostedAccount(tx: SqlClient, owner: string, sessionHash: string) {
  const owned = (statement: string) => tx.query(statement, [owner]);
  const user = await owned("SELECT id FROM users WHERE id = $1 FOR UPDATE");
  if (!user.rowCount) return "changed" as const;
  const session = await tx.query(
    `SELECT id FROM auth_sessions WHERE user_id = $1 AND session_hash = $2
       AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR UPDATE`,
    [owner, sessionHash],
  );
  if (!session.rowCount) return "changed" as const;

  await owned("SELECT id FROM sessions WHERE user_id = $1 FOR UPDATE");
  const active = await owned(`
    SELECT 1 FROM runs WHERE user_id = $1 AND status IN ('created', 'running', 'paused')
    UNION ALL SELECT 1 FROM sessions WHERE user_id = $1 AND active_run_id IS NOT NULL
    UNION ALL SELECT 1 FROM canonical_turn_admissions a JOIN sessions s ON a.session_id = s.id
      WHERE s.user_id = $1 AND a.execution_state <> 'settled'
    LIMIT 1`);
  if (active.rowCount) return "active" as const;

  // Canonical event and projection stores predate the relational ownership
  // cascade. Resolve their IDs from the server's records before removing them.
  await owned(`
    WITH threads AS (
      SELECT thread_id FROM sessions WHERE user_id = $1::uuid
      UNION SELECT thread_id FROM canonical_thread_projections WHERE user_id = $1::uuid::text
    ), owned_runs AS (
      SELECT id FROM runs WHERE user_id = $1::uuid
      UNION SELECT run_id FROM canonical_run_projections WHERE user_id = $1::uuid::text
    ), removed_artifacts AS (
      DELETE FROM artifact_metadata WHERE thread_id IN (SELECT thread_id FROM threads)
        OR run_id IN (SELECT id FROM owned_runs)
      RETURNING artifact_id, payload_object_key
    ), removed_events AS (
      DELETE FROM canonical_lifecycle_events WHERE thread_id IN (SELECT thread_id FROM threads)
      RETURNING turn_id, CASE event_type
        WHEN 'workspace.snapshot_captured' THEN event_json #> '{payload,snapshot,artifact}'
        WHEN 'artifact.created' THEN event_json #> '{payload,artifact}'
      END AS artifact
    ), runtime_objects AS (
      SELECT artifact_id, payload_object_key FROM removed_artifacts
      UNION SELECT artifact->>'artifactId', artifact #>> '{payloadRef,objectKey}' FROM removed_events
    ), removed_inbox AS (
      DELETE FROM runtime_event_inbox WHERE payload_json->>'runId' IN (SELECT id FROM owned_runs)
        OR payload_json->>'sessionId' IN (SELECT id::text FROM sessions WHERE user_id = $1::uuid)
    ), removed_projections AS (
      DELETE FROM canonical_lifecycle_projections WHERE turn_id IN (SELECT turn_id FROM removed_events)
    ), removed_history AS (
      DELETE FROM canonical_events WHERE thread_id IN (SELECT thread_id FROM threads)
        OR run_id IN (SELECT id FROM owned_runs)
    ), removed_sequences AS (
      DELETE FROM canonical_event_scope_sequences WHERE
        (scope_type = 'thread' AND scope_id IN (SELECT thread_id FROM threads)) OR
        (scope_type = 'run' AND scope_id IN (SELECT id FROM owned_runs))
    ), removed_manifests AS (
      DELETE FROM workspace_manifests WHERE run_id IN (SELECT id FROM owned_runs)
        OR workspace_id IN (SELECT id::text FROM workspaces WHERE user_id = $1::uuid)
    )
    INSERT INTO account_artifact_cleanup (owner_id, artifact_id)
      SELECT $1::uuid, '' UNION ALL
      SELECT $1::uuid, artifact_id FROM runtime_objects
        WHERE artifact_id ~ '^art_[0-9a-f]{64}$'
          AND payload_object_key = 'edit-artifacts/runtime-turn/v1/' || artifact_id || '.json'`);

  await owned("DELETE FROM canonical_thread_projections WHERE user_id = $1::uuid::text");
  await owned("DELETE FROM canonical_run_projections WHERE user_id = $1::uuid::text");
  await owned("DELETE FROM task_checkouts WHERE workspace_id IN (SELECT id::text FROM workspaces WHERE user_id = $1)");
  await owned("DELETE FROM workspace_snapshots WHERE workspace_id IN (SELECT id::text FROM workspaces WHERE user_id = $1)");
  await owned("DELETE FROM legacy_history_import_receipts WHERE user_id = $1");
  await owned("DELETE FROM provider_audit_events WHERE user_id = $1");
  await owned(`UPDATE cloud_invitations SET user_id = NULL,
    login = encode(sha256(login::bytea), 'hex'),
    github_subject = encode(sha256(github_subject::bytea), 'hex') WHERE user_id = $1`);

  // Cascades include every login, OAuth grant, session, credential, workspace
  // and transcript belonging to this user. Shared repository records stay.
  await owned("DELETE FROM users WHERE id = $1");
  return "deleted" as const;
}
