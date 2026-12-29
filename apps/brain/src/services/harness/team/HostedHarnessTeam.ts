import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import type { TurnAdmissionRecord } from "@repo/persistence";
import { runIdFromTurnId, type InterruptTurnIdentity, type InterruptTurnResponse } from "@repo/platform-protocol";
import { AppServerEnvironmentIdSchema, HarnessTeamResponseSchema, type TurnScopeBootstrap, type HarnessTeamCommand, type HarnessTeamScope } from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { teamViews } from "./TeamSnapshot";
import { readTeamNotice } from "./TeamMailbox";
import { addressSchema, authorizeTeam } from "./TeamQueue";
import { executionReceipt, stopTeam, teamReceipt, visibleParentTasks, type Delegation } from "./TeamStore";

/** A runtime stop applies to descendants of that exact attempt. The queue
 * also checks persisted cancellation for delayed admissions and lost replies. */
export async function interruptScheduledReviews(
  env: Env, userId: string, parent: InterruptTurnIdentity, receipt: InterruptTurnResponse,
) {
  const { workspaceId, sessionId, threadId, runId, turnId, runAttemptId } = parent;
  if (!env.EDIT_ARTIFACTS || !env.APP_SERVER_ENVIRONMENT_ID || receipt.runId !== runId ||
      runIdFromTurnId(turnId) !== runId) return;
  const event = receipt.terminalEvent;
  if (event ? event.type !== "turn.interrupted" || event.turnId !== turnId ||
      event.runAttemptId !== runAttemptId || event.threadId !== threadId :
      !receipt.accepted || receipt.status !== "interrupt_requested") return;
  const environmentId = AppServerEnvironmentIdSchema.parse(env.APP_SERVER_ENVIRONMENT_ID);
  const address = addressSchema.parse({ userId, scope: { sessionId, workspaceId, environmentId } });
  const { store } = await authorizeTeam(env, address, AbortSignal.timeout(5000), environmentId);
  try {
    await store.recordStop({ threadId, turnId, runAttemptId });
  } finally {
    await store.update(entries => {
      for (const { run, sourceAttempt, delegation } of entries) {
        const origin = delegation ?? sourceAttempt;
        if ((delegation?.turnId ?? run.sourceTurnId) === turnId && origin?.threadId === threadId &&
            origin.runAttemptId === runAttemptId)
          stopTeam(entries, { type: "stop", runId: run.id });
      }
    });
  }
}

export function composeHostedHarnessTeam(
  env: Env, userId: string, expectedEnvironmentId: string | null, signal: AbortSignal,
  parent?: { threadId: string; delegation?: Delegation; reviewedBuild?: true; returnToLead?: true },
): NonNullable<AppServerComposition["harnessTeam"]> {
  async function apply(scope: HarnessTeamScope, command?: HarnessTeamCommand, includeExecution = false) {
    const address = { userId, scope };
    const { store } = await authorizeTeam(env, address, signal, expectedEnvironmentId);
    if (command && command.type !== "stop") {
      if (parent?.reviewedBuild && (command.type !== "start" || command.sourceAttempt?.threadId !== parent.threadId))
        throw new AppServerOperationError(409, "conflict", "Review attempt changed.", undefined, false);
      const queue = env.HARNESS_TEAM_RUNTIME;
      if (!queue)
        throw new AppServerOperationError(503, "server_unavailable", "Team runtime unavailable.", undefined, false);
      const stub = queue.get(queue.newUniqueId());
      const response = await stub.fetch("https://team.internal/admit", {
        method: "POST", body: JSON.stringify({ ...address, command, delegation: parent?.delegation,
          reviewedBuild: parent?.reviewedBuild, returnToLead: parent?.returnToLead }),
      });
      if (response.status === 409)
        throw new AppServerOperationError(409, "conflict", await response.text(), undefined, false);
      if (!response.ok)
        throw new AppServerOperationError(503, "server_unavailable", "Team admission unavailable.", undefined, false);
      return HarnessTeamResponseSchema.parse(await response.json());
    }
    const entries = await store.update(command ? items => stopTeam(items, command) : undefined);
    const visible = parent ? visibleParentTasks(entries, parent.threadId) : entries;
    return { runs: visible.map(includeExecution ? executionReceipt : teamReceipt) };
  }
  async function handle<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(503, "server_unavailable",
        "Team state unavailable. Read the conversation before submitting more work.", undefined, false);
    }
  }
  const views = teamViews(async scope =>
    (await authorizeTeam(env, { userId, scope }, signal, expectedEnvironmentId)).store, userId, parent?.threadId);
  return {
    snapshot: input => handle(() => views.snapshot(input)),
    detail: input => handle(() => views.detail(input)),
    read: ({ includeExecution, ...scope }) => handle(() => apply(scope, undefined, includeExecution)),
    command: ({ command, ...scope }) => handle(() => apply(scope, command)),
  };
}

export async function hostedParentTeamNotice(
  env: Env, admission: TurnAdmissionRecord,
  parent: { userId: string; sessionId: string; runId: string; identity: TurnScopeBootstrap },
) {
  const { userId, sessionId, runId, identity } = parent;
  const { admissionOrder } = admission;
  if (!env.EDIT_ARTIFACTS || !env.APP_SERVER_ENVIRONMENT_ID ||
      admission.state !== "admitted" || admission.executionState !== "pending" ||
      admission.harnessSelection?.selection || admission.userId !== userId ||
      admission.sessionId !== sessionId || admission.workspaceId !== identity.workspaceId ||
      admission.threadId !== identity.threadId || admission.turnId !== identity.turnId ||
      admission.runAttemptId !== identity.runAttemptId || admission.runId !== runId ||
      admissionOrder === null || !Number.isSafeInteger(admissionOrder) || admissionOrder < 1) return;
  const environmentId = AppServerEnvironmentIdSchema.parse(env.APP_SERVER_ENVIRONMENT_ID);
  if (admission.harnessSelection && admission.harnessSelection.environmentId !== environmentId) return;
  const address = addressSchema.parse({
    userId, scope: { sessionId, workspaceId: identity.workspaceId, environmentId },
  });
  const { store } = await authorizeTeam(env, address, AbortSignal.timeout(5000), environmentId);
  return readTeamNotice(env.EDIT_ARTIFACTS, store, userId, address.scope, identity.threadId, admissionOrder);
}
