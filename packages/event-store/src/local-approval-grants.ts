import type Database from "better-sqlite3";
import {
  LifecycleEventSchema,
  PlatformEventSchema,
  type PermissionProfileId,
} from "@repo/platform-protocol";
import { readLocalOwnedThread } from "./local-thread-ownership.js";
import type { LocalThreadRuntimeScope } from "./local-thread-runtime-summary.js";
import { LocalWorkspaceGrantRecords } from "./local-workspace-grants.js";

export type LocalApprovalGrantQuery = LocalThreadRuntimeScope & {
  permissionProfileId: PermissionProfileId;
  workspaceGrantedAt: string;
  matcherKey: string;
  workspaceEditKey?: string;
  validAfter: string;
};

/** Read only canonical approvals from the granted Thread. No separate permission cache. */
export function hasLocalApprovalGrant(database: Database.Database, scope: LocalApprovalGrantQuery): boolean {
  const workspace = new LocalWorkspaceGrantRecords(database).read(scope.workspaceId);
  if (workspace?.version !== 2 || workspace.grant.readiness !== "ready" ||
      workspace.grant.grantedAt !== scope.workspaceGrantedAt) return false;
  readLocalOwnedThread(database, scope);
  // Narrow by admission and matcher in SQLite before decoding any tool history.
  const row = database.prepare(`
    SELECT a.run_id, a.turn_id, a.run_attempt_id, p.event_json AS admission,
      r.event_json AS request, d.event_json AS decision
    FROM turn_admissions a
    JOIN events p ON p.family = 'platform' AND p.event_id = a.run_event_id
    JOIN events r ON r.family = 'lifecycle' AND r.stream_type = 'turn' AND r.stream_id = a.turn_id
    JOIN events d ON d.family = 'lifecycle' AND d.stream_type = 'turn' AND d.stream_id = a.turn_id
      AND d.sequence > r.sequence
      AND json_extract(d.event_json, '$.approvalId') = json_extract(r.event_json, '$.approvalId')
    WHERE a.thread_id = ? AND a.workspace_id = ?
      AND json_extract(r.event_json, '$.type') = 'approval.requested'
      AND (
        (json_extract(d.event_json, '$.payload.grantScope') = 'matching_in_chat'
          AND EXISTS (SELECT 1 FROM json_each(r.event_json, '$.payload.metadata.grantResourceKeys') WHERE value = ?))
        OR (json_extract(d.event_json, '$.payload.grantScope') = 'workspace_edits_in_chat'
          AND json_extract(r.event_json, '$.payload.metadata.grantWorkspaceEditKey') = ?)
      )
      AND json_extract(r.event_json, '$.payload.metadata.grantWorkspaceGrantedAt') = ?
      AND json_extract(r.event_json, '$.payload.metadata.permissionProfileId') = ?
      AND json_extract(d.event_json, '$.type') = 'approval.decided'
      AND json_extract(d.event_json, '$.payload.status') = 'approved'
      AND json_extract(d.event_json, '$.payload.decidedBy') = ?
      AND julianday(json_extract(d.event_json, '$.createdAt')) BETWEEN julianday(?) AND julianday('now')
    ORDER BY d.sequence DESC LIMIT 1
  `).get(scope.threadId, scope.workspaceId, scope.matcherKey, scope.workspaceEditKey ?? null, scope.workspaceGrantedAt,
    scope.permissionProfileId, scope.userId, scope.validAfter) as {
      run_id: string; turn_id: string; run_attempt_id: string; admission: string; request: string; decision: string;
    } | undefined;
  if (!row) return false;
  const admission = PlatformEventSchema.parse(JSON.parse(row.admission));
  const request = LifecycleEventSchema.parse(JSON.parse(row.request));
  const decision = LifecycleEventSchema.parse(JSON.parse(row.decision));
  if (admission.type !== "run.created" || request.type !== "approval.requested" ||
      decision.type !== "approval.decided") return false;
  const run = admission.payload.run;
  if (run.id !== row.run_id || run.threadId !== scope.threadId || run.workspaceId !== scope.workspaceId ||
      run.userId !== scope.userId || run.permissionProfileId !== scope.permissionProfileId ||
      run.harnessSelection?.selection != null || run.mode !== "auto_edit" || run.executionCapability !== "repository" ||
      [request, decision].some(event => event.turnId !== row.turn_id || event.threadId !== run.threadId ||
        event.runAttemptId !== row.run_attempt_id || event.producer.id !== run.workerId)) return false;
  const { metadata, options } = request.payload;
  const choice = decision.payload.grantScope;
  return Boolean(metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
    metadata.grantWorkspaceId === scope.workspaceId && metadata.grantWorkspaceGrantedAt === scope.workspaceGrantedAt &&
    metadata.permissionProfileId === scope.permissionProfileId && /^grant:v3:[a-f0-9]{64}$/.test(scope.matcherKey) &&
    ((choice === "matching_in_chat" && Array.isArray(metadata.grantResourceKeys) &&
      metadata.grantResourceKeys.includes(scope.matcherKey)) ||
      (choice === "workspace_edits_in_chat" && scope.workspaceEditKey &&
        metadata.grantWorkspaceEditKey === scope.workspaceEditKey)) &&
    Array.isArray(options) && options.some(option => option && typeof option === "object" &&
      !Array.isArray(option) && option.id === `allow_${choice}`) &&
    decision.itemId === request.itemId && decision.approvalId === request.approvalId &&
    decision.sequence > request.sequence && decision.payload.status === "approved" &&
    decision.payload.decidedBy === scope.userId);
}
