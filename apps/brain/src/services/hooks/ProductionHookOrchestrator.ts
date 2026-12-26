import { workspaceIdFromExternalId } from "@repo/platform-protocol";
import { createHookObserverExecutor, HookRegistry, RuntimeHookDispatcher } from "@repo/runtime-kernel";
import { z } from "zod";
import type { Env } from "../../types/ai";
import { withHookDefinitionRepository } from "./HookDefinitionPersistenceFactory";
import { withWorkspaceRepository } from "../workspaces/WorkspacePersistenceFactory";

const ScopeIdSchema = z.string().uuid();

export interface ProductionHookOrchestratorInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly runAttemptId: string;
  readonly workspaceRoot: string;
  readonly prompt: string;
  readonly selectedMode: "auto_edit" | "plan";
  readonly backendId: string;
}

/** Authorize once per attempt, before the first handler runs. */
export class ProductionHookOrchestrator extends RuntimeHookDispatcher {
  constructor(env: Env, input: ProductionHookOrchestratorInput) {
    const userId = ScopeIdSchema.parse(input.userId);
    const workspaceId = ScopeIdSchema.parse(input.workspaceId);
    super({
      ...input,
      workspaceId: workspaceIdFromExternalId(workspaceId),
      executor: createHookObserverExecutor(),
      async loadRegistry() {
        const authorized = await withWorkspaceRepository(env, async (repository) =>
          (await repository.listWorkspaces(userId, workspaceId)).some((entry) => entry.workspace.id === workspaceId),
        );
        if (!authorized) throw new Error("Hook runtime scope is not authorized.");
        const records = await withHookDefinitionRepository(env, async (repository) =>
          repository.list({ userId, workspaceId }),
        );
        return new HookRegistry(records.map((record) => record.definition));
      },
    });
  }
}
