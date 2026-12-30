import { restrictedInspectionPath } from "@legioncode/execution-engine/runtime/engine/CloudChildWindow";
import { requestEdit } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import type { RuntimeExecutionService } from "@legioncode/execution-engine/runtime";
import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
import type { SecureExecutionWorkspaceScope } from "../RuntimeWorkspaceScope";
import { sameWorkspaceScope } from "../../services/ExecutionService";

const verification = LocalSubagentAssignmentSchema.shape.verification.unwrap();

function relative(value: unknown): boolean {
  return typeof value === "string" && !restrictedInspectionPath(value);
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
    case "edit_file": {
      const { expectedReplacements, replaceAll, ...edit } = input;
      return writable && expectedReplacements === 1 && replaceAll === false &&
        requestEdit.parameters.safeParse(edit).success && edit.oldText !== edit.newText &&
        LocalSubagentAssignmentSchema.shape.owned_paths.unwrap().safeParse([input.path]).success;
    }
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
  assertLease: () => Promise<void>,
): RuntimeExecutionService {
  if (parent.runId !== physical.runId || parent.workspaceId !== physical.workspaceId ||
      parent.threadId !== physical.threadId || parent.turnId !== physical.turnId ||
      parent.runAttemptId === physical.runAttemptId || parent.root === physical.root)
    throw new Error("WORKER_SCOPE_MISMATCH");
  let verificationRequested = false;
  return Object.freeze({
    async execute(plugin, action, input, options) {
      const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      signal.throwIfAborted();
      const payload = { ...input };
      if (!options?.scope || !sameWorkspaceScope(options.scope, parent) ||
          !permitted(plugin, action, payload, writable) || (plugin === "bash" && verificationRequested)) throw new Error("WORKER_EXECUTION_DENIED");
      if (plugin === "bash") verificationRequested = true;
      await assertLease();
      signal.throwIfAborted();
      return service.execute(plugin, action, payload, {
        scope: physical, onOutput: options.onOutput,
        signal,
      });
    },
    async awaitQuiescence(input) {
      return input.turnId === parent.turnId && !!service.awaitQuiescence && await service.awaitQuiescence(input);
    },
  } satisfies RuntimeExecutionService);
}
