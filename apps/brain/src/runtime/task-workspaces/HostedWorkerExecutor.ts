import type { RuntimeExecutionService } from "@legioncode/execution-engine/runtime";
import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
import type { SecureExecutionWorkspaceScope } from "../RuntimeWorkspaceScope";
import { sameWorkspaceScope } from "../../services/ExecutionService";

const verification = LocalSubagentAssignmentSchema.shape.verification.unwrap();

function relative(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && !value.startsWith("/") &&
    !/[\\\0]/u.test(value) && !value.split("/").includes("..");
}

function permitted(plugin: string, action: string, input: Record<string, unknown>, writable: boolean) {
  if (plugin === "bash") {
    return writable && action === "run" && verification.safeParse(input.command).success &&
      Object.keys(input).every(key => key === "command" || key === "description");
  }
  if (plugin !== "filesystem" || (input.path !== undefined && !relative(input.path))) return false;
  switch (action) {
    case "read_file": return relative(input.path);
    case "list_files": return true;
    case "glob": return relative(input.pattern) && input.cursor === undefined;
    case "edit_file":
      return writable && input.expectedReplacements === 1 && input.replaceAll === false &&
        LocalSubagentAssignmentSchema.shape.owned_paths.unwrap().safeParse([input.path]).success;
    default: return false;
  }
}

/** The kernel owns assignment, permission and approval. Only normalized relative
 * tool inputs cross from its logical scope into this physical checkout. */
export function hostedWorkerExecutor(
  service: RuntimeExecutionService,
  parent: SecureExecutionWorkspaceScope,
  physical: SecureExecutionWorkspaceScope,
  lifetime: AbortSignal,
  writable: boolean,
): RuntimeExecutionService {
  return Object.freeze({
    async execute(plugin, action, input, options) {
      lifetime.throwIfAborted();
      if (!options?.scope || !sameWorkspaceScope(options.scope, parent) ||
          !permitted(plugin, action, input, writable)) throw new Error("WORKER_EXECUTION_DENIED");
      return service.execute(plugin, action, { ...input }, {
        scope: physical, onOutput: options.onOutput,
        signal: options.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime,
      });
    },
    async awaitQuiescence(input) {
      return input.turnId === parent.turnId && !!service.awaitQuiescence && await service.awaitQuiescence(input);
    },
  } satisfies RuntimeExecutionService);
}
