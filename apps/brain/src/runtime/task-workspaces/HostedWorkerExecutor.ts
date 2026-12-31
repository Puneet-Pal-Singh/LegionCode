import { z } from "zod";
import { restrictedInspectionPath } from "@legioncode/execution-engine/runtime/engine/CloudChildWindow";
import { requestEdit } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import type { RuntimeExecutionService } from "@legioncode/execution-engine/runtime";
import { LocalSubagentAssignmentSchema, ProtocolErrorSchema, toPublicProtocolError } from "@repo/platform-protocol";
import type { SecureExecutionWorkspaceScope } from "../RuntimeWorkspaceScope";
import { sameWorkspaceScope } from "../../services/ExecutionService";

const verification = LocalSubagentAssignmentSchema.shape.verification.unwrap();

export function hostedWorkerCapabilities(writable: boolean) {
  return Object.freeze({
    source: "authorized-commit",
    edit: writable,
    shell: false,
    git: false,
    verification: writable ? Object.freeze([...verification.options]) : null,
  } as const);
}

const path = z.string().refine(relative);
const read = z.object({
  path,
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1000).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  byteColumn: z.number().int().min(0).max(4194304).optional(),
}).strict();
const list = z.object({ path }).strict();
const glob = list.extend({ pattern: path, maxResults: z.number().int().min(1).max(200).optional() });
const success = z.object({ success: z.literal(true), status: z.literal("success") });

const failedExecution = z.object({
  success: z.literal(false),
  metadata: z.object({ success: z.literal(false), runtimeFailure: ProtocolErrorSchema }),
});
const confirmedExit = z.object({
  secureCode: z.literal("TOOL_COMMAND_EXITED"), secureStatus: z.literal("failure"),
  httpStatus: z.literal(422), reason: z.literal("command_exited"),
  exitCode: z.number().int().min(1).max(255).refine(value => value !== 137),
});

// The registry needs a complete tool result to forward typed failure evidence.
// Copy only the settlement facts consumed by classifyToolFailure.
function privateFailure(result: unknown, command: boolean) {
  const parsed = failedExecution.safeParse(result);
  const failure = parsed.success ? parsed.data.metadata.runtimeFailure : undefined;
  const runtimeFailure = toPublicProtocolError(failure && { code: failure.code, retryable: failure.retryable });
  const exit = confirmedExit.safeParse(failure?.details);
  const details = command && failure?.code === "command_failed" && !failure.retryable && exit.success
    ? exit.data
    : failure?.code === "policy_denied" && failure.details?.secureCode === "TOOL_POLICY_DENIED"
      ? { secureCode: "TOOL_POLICY_DENIED" } : null;
  return {
    success: false, title: "Private worker", output: runtimeFailure.message, truncated: false,
    metadata: { success: false, runtimeFailure: { ...runtimeFailure, details } },
  };
}

// Only known refusals before dispatch are recoverable. Never catch lease,
// transport or settlement errors here.
function refused(code: "validation_failed" | "tool_unavailable_in_backend") {
  const runtimeFailure = toPublicProtocolError({ code, retryable: false });
  return {
    success: false, title: "Private worker", output: runtimeFailure.message, truncated: false,
    metadata: { success: false, runtimeFailure },
  };
}

function relative(value: unknown): boolean {
  return typeof value === "string" && !restrictedInspectionPath(value);
}

function permitted(plugin: string, action: string, input: Record<string, unknown>, writable: boolean) {
  if (plugin === "bash") {
    return writable && action === "run" && verification.safeParse(input.command).success &&
      input.cwd === undefined && (input.description === undefined || input.description === "Execute bash") &&
      Object.keys(input).every(key => key === "command" || key === "cwd" || key === "description");
  }
  if (plugin !== "filesystem" || !relative(input.path)) return false;
  switch (action) {
    case "read_file": return read.safeParse(input).success;
    case "list_files": return list.safeParse(input).success;
    case "glob": return glob.safeParse(input).success;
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
  permissionsCurrent: () => boolean,
): RuntimeExecutionService {
  if (parent.runId !== physical.runId || parent.workspaceId !== physical.workspaceId ||
      parent.threadId !== physical.threadId || parent.turnId !== physical.turnId ||
      parent.runAttemptId === physical.runAttemptId || parent.root === physical.root)
    throw new Error("WORKER_SCOPE_MISMATCH");
  let verificationRequested = false;
  const reads = new Set<string>();
  return Object.freeze({
    async execute(plugin, action, input, options) {
      const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      signal.throwIfAborted();
      const payload = { ...input };
      if (plugin === "filesystem" && (action === "list_files" || action === "glob") && payload.path === undefined)
        payload.path = ".";
      if (!options?.scope || !sameWorkspaceScope(options.scope, parent))
        throw new Error("WORKER_SCOPE_MISMATCH");
      if (!permitted(plugin, action, payload, writable) || (plugin === "bash" && verificationRequested))
        return refused("tool_unavailable_in_backend");
      if (action === "edit_file" && (typeof payload.path !== "string" || !reads.delete(payload.path)))
        return refused("validation_failed");
      if (plugin === "bash") {
        verificationRequested = true;
        reads.clear();
      }
      const mutation = plugin === "bash" || action === "edit_file";
      const policy = options.workerPolicy;
      const authorized = !mutation || await policy?.reauthorize();
      signal.throwIfAborted();
      await assertLease();
      signal.throwIfAborted();
      // Approval may have outlived the session generation. Check the exact
      // checkout lineage and durable generation after physical validation.
      if (mutation) {
        if (!authorized || !policy?.current()) return refused("tool_unavailable_in_backend");
        if (!policy.assertLease) throw new Error("WORKER_ACTION_AUTHORITY_UNAVAILABLE");
        await policy.assertLease();
        signal.throwIfAborted();
        if (!policy.current()) return refused("tool_unavailable_in_backend");
      }
      if (!permissionsCurrent())
        return refused("tool_unavailable_in_backend");
      // Never stream a private source window or verification log to observers.
      const result = await service.execute(plugin, action, plugin === "bash" ? { command: payload.command } : payload,
        { scope: physical, signal });
      signal.throwIfAborted();
      await assertLease();
      signal.throwIfAborted();
      if (!success.safeParse(result).success)
        return privateFailure(result, plugin === "bash");
      if (!mutation && !permissionsCurrent()) return refused("tool_unavailable_in_backend");
      if (action === "read_file" && typeof payload.path === "string") reads.add(payload.path);
      if (plugin === "bash" || action === "edit_file")
        return { success: true, status: "success", output: "Private worker operation completed." };
      return result;
    },
    async awaitQuiescence(input) {
      return input.turnId === parent.turnId && !!service.awaitQuiescence && await service.awaitQuiescence(input);
    },
  } satisfies RuntimeExecutionService);
}
