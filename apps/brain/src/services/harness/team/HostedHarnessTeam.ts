import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import type { TurnAdmissionRecord } from "@repo/persistence";
import { AppServerEnvironmentIdSchema, HarnessTeamResponseSchema, type TurnScopeBootstrap, type HarnessTeamCommand, type HarnessTeamScope } from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { readTeamNotice } from "./TeamMailbox";
import { addressSchema, authorizeTeam } from "./TeamQueue";
import { stopTeam, teamReceipt } from "./TeamStore";

export function composeHostedHarnessTeam(
  env: Env, userId: string, expectedEnvironmentId: string | null, signal: AbortSignal,
): NonNullable<AppServerComposition["harnessTeam"]> {
  async function apply(scope: HarnessTeamScope, command?: HarnessTeamCommand) {
    const address = { userId, scope };
    const { store } = await authorizeTeam(env, address, signal, expectedEnvironmentId);
    if (command && command.type !== "stop") {
      const queue = env.HARNESS_TEAM_RUNTIME;
      if (!queue)
        throw new AppServerOperationError(503, "server_unavailable", "Team runtime unavailable.", undefined, false);
      const stub = queue.get(queue.newUniqueId());
      const response = await stub.fetch("https://team.internal/admit", {
        method: "POST", body: JSON.stringify({ ...address, command }),
      });
      if (response.status === 409)
        throw new AppServerOperationError(409, "conflict", await response.text(), undefined, false);
      if (!response.ok)
        throw new AppServerOperationError(503, "server_unavailable", "Team admission unavailable.", undefined, false);
      return HarnessTeamResponseSchema.parse(await response.json());
    }
    const entries = await store.update(command ? items => stopTeam(items, command) : undefined);
    return { runs: entries.map(teamReceipt) };
  }
  async function handle(scope: HarnessTeamScope, command?: HarnessTeamCommand) {
    try {
      return await apply(scope, command);
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(503, "server_unavailable",
        "Team state unavailable. Read the conversation before submitting more work.", undefined, false);
    }
  }
  return {
    read: scope => handle(scope),
    command: ({ command, ...scope }) => handle(scope, command),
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
  return readTeamNotice(env.EDIT_ARTIFACTS, store, userId, address.scope, admissionOrder);
}
