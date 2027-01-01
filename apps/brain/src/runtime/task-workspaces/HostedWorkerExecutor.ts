import { z } from "zod";
import { childReadWindow, restrictedInspectionPath } from "@legioncode/execution-engine/runtime/engine/CloudChildWindow";
import { requestEdit } from "@legioncode/execution-engine/runtime/engine/WorkerEdits";
import type { HostedWorkerAssignment, RuntimeExecutionService } from "@legioncode/execution-engine/runtime";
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

const readResult = success.extend({ output: z.string() });
const readReceipt = z.object({ workerReadSha256: z.string().regex(/^[a-f0-9]{64}$/u) });
type ReadTicket = { digest?: string };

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

type Generation = {
  turn: string;
  rootTurn: string;
  checkLease(): Promise<void>;
  signal: AbortSignal;
  paths: ReadonlySet<string>;
  verification: string | undefined;
  lent: Set<string>;
  reads: Map<string, ReadTicket>;
  editing?: string;
};

// One authority per physical checkout. Retain the original grant through follow-ups,
// but expire read evidence and descendant reservations with their exact generation.
export class WorkerCheckoutAuthority {
  private grant?: string;
  private generation = 0;
  private active?: Generation;

  constructor(
    private readonly id: string,
    private readonly writable: boolean,
    private readonly lifetime: AbortSignal,
    private readonly checkPhysical: () => Promise<void>,
    private readonly family: ReadonlyMap<string, WorkerCheckoutAuthority>,
  ) {}

  bind({ generation, parent, access, signal }: HostedWorkerAssignment) {
    const owner = parent && this.family.get(parent.delegationId)?.current();
    const paths = access.role === "worker"
      ? LocalSubagentAssignmentSchema.shape.owned_paths.unwrap().safeParse(access.paths).data : [];
    const script = access.role === "worker" ? access.verification : undefined;
    if (!paths || !verification.optional().safeParse(script).success)
      throw new Error("WORKER_ASSIGNMENT_MISMATCH");
    const grant = JSON.stringify([parent?.delegationId, paths, script]);
    if (!Number.isSafeInteger(generation) || generation < 1 || this.current() ||
        (this.grant !== undefined && (grant !== this.grant || generation !== this.generation + 1)) ||
        (paths.length && (!this.writable || (this.grant === undefined && generation !== 1))) ||
        new Set(paths.map(path => path.toLowerCase())).size !== paths.length ||
        paths.some(restrictedInspectionPath) ||
        (parent && (!owner || owner.turn !== parent.turn || generation !== 1 || script ||
          paths.some(path => !owner.paths.has(path) || owner.lent.has(path) || owner.editing === path))))
      throw new Error("WORKER_ASSIGNMENT_MISMATCH");
    const bound = AbortSignal.any([this.lifetime, signal, ...(owner ? [owner.signal] : [])]);
    bound.throwIfAborted();
    if (owner) {
      for (const path of paths) {
        owner.reads.delete(path);
        owner.lent.add(path);
      }
      bound.addEventListener("abort", () => {
        for (const path of paths) owner.lent.delete(path);
      }, { once: true });
    }
    this.grant = grant;
    this.generation = generation;
    const turn = this.id + "_" + generation;
    // Capture the exact parent generation. A later follow-up cannot adopt
    // a child issued to its predecessor, even on the same physical checkout.
    const checkLease = async () => {
      bound.throwIfAborted();
      await Promise.all([this.checkPhysical(), owner?.checkLease()]);
      bound.throwIfAborted();
    };
    this.active = { turn, rootTurn: owner?.rootTurn ?? turn, checkLease, signal: bound, paths: new Set(paths),
      verification: script, lent: new Set(), reads: new Map() };
    return bound;
  }

  async assertAssignment(root: string, generation: number) {
    // Preserve the original Stop reason for the session cancellation handler.
    // checkLease throws from the captured signal before doing any I/O.
    const assignment = this.active;
    if (!assignment || assignment.rootTurn !== root + "_" + generation)
      throw new Error("WORKER_ASSIGNMENT_MISMATCH");
    await assignment.checkLease();
  }

  // Publication ends the tool generation before the private journal confirms
  // delivery. Only its direct checkout can confirm, until the next bind.
  async assertReportLease(generation: number) {
    const last = this.active;
    if (!last?.signal.aborted || last.turn !== last.rootTurn || generation !== this.generation)
      throw new Error("WORKER_REPORT_MISMATCH");
    await this.checkPhysical();
    if (this.active !== last) throw new Error("WORKER_REPORT_MISMATCH");
  }

  current() {
    return this.active?.signal.aborted ? undefined : this.active;
  }
}

/** The kernel owns assignment, permission and approval. Only normalized relative
 * tool inputs cross from its logical scope into this physical checkout. */
export function hostedWorkerExecutor(
  service: RuntimeExecutionService,
  parent: SecureExecutionWorkspaceScope,
  physical: SecureExecutionWorkspaceScope,
  authority: WorkerCheckoutAuthority,
  permissionsCurrent: () => boolean,
): RuntimeExecutionService {
  if (parent.runId !== physical.runId || parent.workspaceId !== physical.workspaceId ||
      parent.threadId !== physical.threadId || parent.turnId !== physical.turnId ||
      parent.runAttemptId === physical.runAttemptId || parent.root === physical.root)
    throw new Error("WORKER_SCOPE_MISMATCH");
  let verificationRequested = false;
  let mutating = false;
  return Object.freeze({
    async execute(plugin, action, input, options) {
      const assignment = authority.current();
      if (!assignment) return refused("tool_unavailable_in_backend");
      const { signal: lifetime, paths, lent, reads } = assignment;
      const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      signal.throwIfAborted();
      const payload = { ...input };
      if (plugin === "filesystem" && (action === "list_files" || action === "glob") && payload.path === undefined)
        payload.path = ".";
      if (!options?.scope || !sameWorkspaceScope(options.scope, parent))
        throw new Error("WORKER_SCOPE_MISMATCH");
      if (!permitted(plugin, action, payload, paths.size > 0) ||
          (plugin === "bash" && (verificationRequested || payload.command !== assignment.verification)) ||
          (action === "edit_file" && (typeof payload.path !== "string" || !paths.has(payload.path) || lent.has(payload.path))))
        return refused("tool_unavailable_in_backend");
      // Only a completed, non-binary text window in this generation can authorize
      // an edit. A late read cannot restore a ticket consumed by a fork or script.
      if (mutating) return refused("tool_unavailable_in_backend");
      const path = typeof payload.path === "string" ? payload.path : undefined;
      const ticket: ReadTicket | undefined = action === "read_file" && path && paths.has(path) && !lent.has(path)
        ? {} : undefined;
      if (ticket && path) reads.set(path, ticket);
      if (action === "edit_file") {
        if (!path) return refused("validation_failed");
        const digest = reads.get(path)?.digest;
        reads.delete(path);
        if (!digest) return refused("validation_failed");
        // Only the host can supply the precondition, after strict tool input validation.
        payload.expectedSha256 = digest;
        assignment.editing = path;
      }
      if (plugin === "bash") {
        verificationRequested = true;
        reads.clear();
      }
      const mutation = plugin === "bash" || action === "edit_file";
      if (mutation) mutating = true;
      try {
        const policy = options.workerPolicy;
        const authorized = !mutation || await policy?.reauthorize();
        signal.throwIfAborted();
        await assignment.checkLease();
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
        await assignment.checkLease();
        signal.throwIfAborted();
        if (!success.safeParse(result).success)
          return privateFailure(result, plugin === "bash");
        if (!mutation && !permissionsCurrent()) return refused("tool_unavailable_in_backend");
        if (action === "read_file") {
          const output = readResult.safeParse(result);
          if (!output.success) return refused("validation_failed");
          if (ticket && path && reads.get(path) === ticket) {
            const receipt = readReceipt.safeParse(result);
            const window = childReadWindow(output.data.output, payload);
            if (receipt.success && window?.includes("\n")) ticket.digest = receipt.data.workerReadSha256;
          }
          // Project every read, including unassigned paths and superseded tickets.
          return output.data;
        }
        if (mutation)
          return { success: true, status: "success", output: "Private worker operation completed." };
        return result;
      } finally {
        if (mutation) {
          delete assignment.editing;
          mutating = false;
        }
      }
    },
    async awaitQuiescence(input) {
      return input.turnId === parent.turnId && !!service.awaitQuiescence && await service.awaitQuiescence(input);
    },
  } satisfies RuntimeExecutionService);
}
