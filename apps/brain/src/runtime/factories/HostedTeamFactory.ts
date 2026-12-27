import type { RunEngineDependencies } from "@legioncode/execution-engine/runtime";
import type { NativeProviderBindingScope } from "@repo/persistence";
import {
  AppServerEnvironmentIdSchema, containsTeamCredential, HarnessTeamResponseSchema, HarnessTeamScopeSchema,
} from "@repo/platform-protocol";
import { z } from "zod";
import { composeHostedHarnessTeam } from "../../services/harness/team/HostedHarnessTeam";
import type { Env } from "../../types/ai";

const id = z.string().uuid();

// The hosted store is partitioned by user, placement, workspace and conversation.
// Run and child IDs are selectors within that partition, never authorization.
function ownedRuns(response: unknown, threadId: string) {
  const { runs } = HarnessTeamResponseSchema.parse(response);
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.id) || new Set(run.children.map(child => child.id)).size !== run.children.length)
      throw new Error("Ambiguous team receipt");
    seen.add(run.id);
  }
  return runs.filter(run => id.safeParse(run.id).success &&
    run.children.every(child => id.safeParse(child.id).success) &&
    (run.sourceTurnId ? run.sourceAttempt?.threadId === threadId : !run.sourceAttempt));
}

function unsafeReport(value: string) {
  return containsTeamCredential(value) ||
    /(?:authorization|cookie|api[-_]?key|password|secret|token)["']?\s*[:=]\s*\S+/iu.test(value) ||
    /\b(?:Bearer|Basic)\s+\S+|:\/\/[^/\s:@]+:[^/\s@]+@|\bAKIA[A-Z0-9]{16}\b/iu.test(value);
}

export function createHostedTeamPort(
  env: Env, claimed: NativeProviderBindingScope, attemptSignal?: AbortSignal,
): RunEngineDependencies["hostedTeam"] {
  const { userId, workspaceId, sessionId, threadId } = claimed;
  const placement = AppServerEnvironmentIdSchema.safeParse(env.APP_SERVER_ENVIRONMENT_ID);
  if (!placement.success || !env.EDIT_ARTIFACTS || !userId || !threadId) return;
  const parsed = HarnessTeamScopeSchema.safeParse({ workspaceId, sessionId, environmentId: placement.data });
  if (!parsed.success) return;
  const scope = Object.freeze(parsed.data);

  return async (request, cancellation) => {
    const signal = attemptSignal ? AbortSignal.any([attemptSignal, cancellation]) : cancellation;
    signal.throwIfAborted();
    const team = composeHostedHarnessTeam(env, userId, scope.environmentId, signal);
    const runs = ownedRuns(await team.read(scope), threadId);
    signal.throwIfAborted();
    if (request.type === "task_status") {
      return JSON.stringify({ runs: runs.filter(run => !request.runId || run.id === request.runId)
        .map(run => ({
          runId: run.id, createdAt: run.createdAt, sourceStatus: run.sourceStatus,
          children: run.children.map(({ id, role, state }) => ({ childId: id, role, state })),
        })) });
    }

    const run = runs.find(item => item.id === request.runId);
    const child = run?.children.find(item => item.id === request.childId);
    if (!run || !child) throw new Error("Team task unavailable");
    const selection = { runId: run.id, childId: child.id };
    if (request.type === "task_report") {
      if (child.state !== "completed" || !child.output?.trim() || unsafeReport(child.output))
        throw new Error("Team report unavailable");
      return JSON.stringify({ ...selection, untrustedReport: child.output });
    }
    if (request.type !== "task_stop" || (child.state !== "queued" && child.state !== "running"))
      throw new Error("Team task is not active");
    const receipt = await team.command({ ...scope, command: { type: "stop", ...selection } });
    signal.throwIfAborted();
    const confirmed = ownedRuns(receipt, threadId).find(item => item.id === run.id);
    if (confirmed?.children.find(item => item.id === child.id)?.state !== "stopped")
      throw new Error("Team stop unconfirmed");
    return JSON.stringify({ ...selection, state: "stopped" });
  };
}
