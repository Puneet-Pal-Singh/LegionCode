import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import { HarnessTeamResponseSchema, type HarnessTeamCommand, type HarnessTeamScope } from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { authorizeTeam } from "./TeamQueue";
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
