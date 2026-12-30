import type { NativeProviderBindingScope } from "@repo/persistence";
import { containsTeamCredential, runIdFromTurnId, TurnIdSchema, type HarnessTeamCommand, type HarnessTeamRun } from "@repo/platform-protocol";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import type { Env } from "../../types/ai";

export function unsafeReport(value: string) {
  return containsTeamCredential(value) ||
    /(?:authorization|cookie|api[-_]?key|password|secret|token)["']?\s*[:=]\s*\S+/iu.test(value) ||
    /\b(?:Bearer|Basic)\s+\S+|:\/\/[^/\s:@]+:[^/\s@]+@|\bAKIA[A-Z0-9]{16}\b/iu.test(value);
}

export async function savedReviewReadiness(env: Env, claimed: NativeProviderBindingScope, environmentId: string) {
  const { sessionId, runId, turnId, threadId, runAttemptId, workspaceId, userId } = claimed;
  const current = await withTurnAdmissionRepository(env, repo => repo.getBySessionAndRunId(sessionId, runId));
  if (!current || current.state !== "admitted" || current.executionState !== "running" ||
      current.userId !== userId || current.workspaceId !== workspaceId || current.sessionId !== sessionId ||
      current.threadId !== threadId || current.runId !== runId || current.turnId !== turnId ||
      current.runAttemptId !== runAttemptId || runIdFromTurnId(TurnIdSchema.parse(turnId)) !== runId)
    return "attempt_unavailable";
  if (current.harnessSelection && current.harnessSelection.environmentId !== environmentId)
    return "placement_mismatch";
  if (current.harnessSelection?.selection || current.nativeProviderBinding?.kind !== "byok")
    return "native_byok_required";
  return "ready";
}

export function savedReviewReceipt(command: Extract<HarnessTeamCommand, { type: "start" }>, run?: HarnessTeamRun) {
  const { runId, prompt, sourceAttempt, sourceTurnId, reviewers, synthesis } = command;
  const targets = synthesis ? [...reviewers, synthesis] : reviewers;
  if (!run || run.id !== runId || run.prompt !== prompt || run.replyTo || run.sourceStatus !== "waiting" ||
      !sourceTurnId || run.sourceTurnId !== sourceTurnId || !sourceAttempt ||
      run.sourceAttempt?.threadId !== sourceAttempt.threadId ||
      run.sourceAttempt.runAttemptId !== sourceAttempt.runAttemptId ||
      run.children.length !== targets.length || targets.some((target, index) => {
        const child = run.children[index];
        return child?.role !== (index < reviewers.length ? "reviewer" : "synthesis") ||
          child.state !== "queued" || child.target.harness !== target.harness || child.target.publicFree !== true ||
          child.target.instanceId !== target.instanceId || child.target.connectionId !== target.connectionId ||
          child.target.accountRevision !== target.accountRevision || child.target.modelId !== target.modelId ||
          child.target.label !== target.label || child.target.focus !== target.focus;
      })) throw new Error("Saved review admission unconfirmed");
  return JSON.stringify({
    runId, sourceStatus: run.sourceStatus,
    children: run.children.map(({ id, role, state, target }) => ({
      childId: id, role, state, modelId: target.modelId, focus: target.focus,
    })),
    delivery: "automatic", instruction: "Waiting for this build to settle. Finish the turn without polling. Results will be delivered automatically.",
  });
}
