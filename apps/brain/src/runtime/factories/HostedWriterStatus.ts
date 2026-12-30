import type { NativeProviderBindingScope } from "@repo/persistence";
import { RunAttemptIdSchema, ThreadIdSchema } from "@repo/platform-protocol";
import { writerIdentity } from "./HostedWriterSession";
import { hasUserCloudAccess } from "../../services/AuthService";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import type { Env } from "../../types/ai";
import { savedReviewReadiness } from "./HostedSavedReview";
import type { WriterProject } from "./HostedWriterCatalog";

// Report only the original admission. Later turns in the same child may use
// different providers or permissions and must never stand in for the writer.
export async function readWriterStatus(env: Env, claim: NativeProviderBindingScope, project: WriterProject,
  childSessionId: string, signal: AbortSignal) {
  const unavailable = { state: "unconfirmed", instruction: "Check the linked chat. Do not relaunch." };
  const { userId, workspaceId, sessionId } = claim;
  const { environmentId, repository } = project;
  const request = new Request("https://team.internal/writers", { signal });
  if (env.APP_SERVER_ENVIRONMENT_ID !== environmentId || sessionId === childSessionId ||
      !await hasUserCloudAccess(request, env, userId) ||
      await savedReviewReadiness(env, claim, environmentId) !== "ready") return unavailable;

  const child = await withTranscriptRepository(env, async repo => {
    const parent = (await repo.listSessions(userId, sessionId)).sessions.find(row => row.id === sessionId);
    if (!parent || parent.writer || parent.archivedAt || parent.userId !== userId || parent.workspaceId !== workspaceId ||
        parent.repository !== repository || parent.activeRunId !== claim.runId || parent.threadId !== claim.threadId) return;
    return (await repo.listSessions(userId, childSessionId)).sessions.find(row => row.id === childSessionId);
  });
  if (!child || child.archivedAt || child.writer?.parentSessionId !== sessionId || child.taskId !== childSessionId ||
      child.userId !== userId || child.workspaceId !== workspaceId || !child.threadId ||
      child.repository !== repository || child.threadId === claim.threadId || !ThreadIdSchema.safeParse(child.threadId).success) return unavailable;
  signal.throwIfAborted();
  const { runId, clientMessageId, turnId } = writerIdentity(childSessionId);
  const admission = await withTurnAdmissionRepository(env, repo => repo.getBySessionAndRunId(childSessionId, runId));
  if (!admission || admission.state !== "admitted" || admission.userId !== userId || admission.workspaceId !== workspaceId ||
      admission.sessionId !== childSessionId || admission.threadId !== child.threadId ||
      admission.runAttemptId === claim.runAttemptId || !RunAttemptIdSchema.safeParse(admission.runAttemptId).success ||
      admission.revisionOfTurnId || admission.continuationOfTurnId || admission.originalPromptId ||
      admission.harnessSelection?.environmentId !== environmentId ||
      runId === claim.runId || admission.runId !== runId || admission.turnId !== turnId || admission.clientMessageId !== clientMessageId) return unavailable;
  const run = await withRunRepository(env, repo => repo.getRun(runId, userId));
  signal.throwIfAborted();
  if (!run || run.id !== runId || run.sessionId !== childSessionId || run.userId !== userId ||
      run.taskId !== child.taskId || run.workspaceId !== workspaceId) return unavailable;
  const terminal = run.status === "completed" || run.status === "failed" || run.status === "cancelled";
  if (terminal !== (admission.executionState === "settled")) return unavailable;
  const active = !terminal && child.activeRunId === runId;
  const state = admission.executionState === "recovery_required" ? "recovery_required"
    : active && child.waitingForInputTurnId === admission.turnId ? "waiting_for_user_input"
    : active && child.status === "waiting_for_approval" ? child.status : run.status;
  const receipt = { childSessionId, runId, threadId: child.threadId, turnId, runAttemptId: admission.runAttemptId };
  if (state === "waiting_for_approval" || state === "waiting_for_user_input")
    return { ...receipt, state, instruction: "The user must respond in the child chat. Lead approval cannot resolve this." };
  return { ...receipt, state, instruction: "Review the original turn in the child chat. Do not poll or relaunch." };
}
