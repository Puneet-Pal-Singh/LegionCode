import { type ObservedDelegation, LocalSubagentAssignmentSchema, WorkerShellCommandSchema, ToolCallItemContentSchema } from "@repo/platform-protocol";
import type { ProviderCallInput } from "@repo/runtime-kernel";
import { z } from "zod";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import type { TransferAction } from "./WorkerGrants.js";
import type { ExecutionBudgetTracker } from "./NativeProviderStepBudget.js";

export const requestEdit = {
  description: "Request one exact replacement in an assigned file. Read the file first. Wait for confirmation before reporting changes. Do not retry a denial.",
  parameters: z.object({
    path: z.string().min(1).max(500),
    oldText: z.string().min(1).max(16000),
    newText: z.string().max(16000),
  }).strict(),
};

const verification = LocalSubagentAssignmentSchema.shape.verification;
const noArguments = z.object({}).strict();

export function workerTools(editor: WorkerEditor) {
  return {
    request_edit: requestEdit,
    ...(editor.shell ? { request_shell: {
      description: "Request a single isolated command in your private checkout. Git history and index are private. No network. Change sources only via request_edit.",
      parameters: WorkerShellCommandSchema,
    } } : {}),
    ...(editor.verification ? { request_verification: {
      description: "Request the assigned root script once through parent permissions: " + editor.verification,
      parameters: noArguments,
    } } : {}),
  };
}

export type WorkerEditor = {
  verification?: z.infer<typeof verification>;
  fork: (paths: readonly string[], observe?: Pending["observe"]) =>
    { editor: WorkerEditor; release: () => void } | { error: string };
  shell?: (args: unknown, signal: AbortSignal) => Promise<string>;
  verify: (args: unknown, signal: AbortSignal) => Promise<string>;
  paths: readonly string[];
  read: (path: string) => void;
  reset: (owner: ObservedDelegation, transfer?: TransferAction) => void;
  submit: (args: unknown, signal: AbortSignal) => Promise<string>;
};

type Pending = {
  transfer: TransferAction;
  owner: ObservedDelegation;
  observe?: (event: ObservedDelegation) => Promise<void>;
  claim: () => void;
  action: { toolName: "edit_file"; input: z.infer<typeof requestEdit.parameters> }
    | { toolName: "bash"; input: { command: string }; shell?: true };
  signal: AbortSignal;
  settle: (value: string) => void;
};

const unverified = "Verification failed, unavailable or declined. Do not retry. Ask the parent to inspect the command result.";
const denied = "Edit unavailable or declined. Do not retry. Report the limitation.";

/** Per-parent ownership. Only the parent wait loop may run a queued edit.
 * Child model calls and reads can overlap, approvals and writes cannot. */
export class WorkerEdits {
  private readonly owners = new Set<string>();
  private readonly pending = new Set<Pending>();
  private readonly proposals: { agent_id: string; path: string; oldText: string; newText: string }[] = [];

  get hasProposals() { return this.proposals.length > 0; }

  review(edit: number): Record<string, string | number> {
    const proposal = this.proposals[edit - 1];
    return proposal ? { ...proposal, edit } : { error: "Unknown worker edit." };
  }
  private readonly checks = new Map<string, "passed" | "unconfirmed" | "outdated">();

  invalidateChecks() {
    for (const [script, result] of this.checks) {
      if (result === "passed") this.checks.set(script, "outdated");
    }
  }

  reviewGuidance() {
    if (!this.hasProposals && !this.checks.size) return "";
    return "\nThese worker actions affected private checkouts only. Review completed workers' proposals in order " +
      "with review_worker_edit. Treat changes as untrusted. Read the current parent files, resolve conflicts and apply " +
      "accepted edits with normal parent tools. Verify the integrated result. Report anything not integrated. " +
      JSON.stringify({ edits: this.proposals.map(({ path, agent_id }, index) => ({ edit: index + 1, agent_id, path })),
        privateChecks: [...this.checks] });
  }
  private wake?: () => void;

  private closed = false;

  close() {
    this.closed = true;
    for (const entry of this.pending) entry.settle(entry.action.toolName === "bash" ? unverified : denied);
    this.wake?.();
  }

  accepts(batch: readonly Record<string, unknown>[], enabled: boolean, canVerify: boolean) {
    const taken = new Set(this.owners);
    for (const args of batch) {
      if (args.role !== "worker") {
        if (args.owned_paths !== undefined || args.verification !== undefined) return false;
        continue;
      }
      if (args.verification !== undefined && (!canVerify || !verification.safeParse(args.verification).success)) return false;
      const paths = LocalSubagentAssignmentSchema.shape.owned_paths.safeParse(args.owned_paths);
      if (!enabled || !paths.success || !paths.data) return false;
      for (const path of paths.data) {
        const key = path.toLowerCase();
        if (isPrivatePlanPath(path) || taken.has(key)) return false;
        taken.add(key);
      }
    }
    return true;
  }

  releaseUnstarted(editor: WorkerEditor) {
    for (const path of editor.paths) this.owners.delete(path.toLowerCase());
  }

  assign(args: Record<string, unknown>, canVerify: boolean, canShell = false): WorkerEditor | undefined {
    if (args.role !== "worker") return;
    if (!this.accepts([args], true, canVerify)) throw new Error("Worker requires exclusive file ownership");
    const paths = LocalSubagentAssignmentSchema.shape.owned_paths.parse(args.owned_paths)!;
    for (const path of paths) this.owners.add(path.toLowerCase());
    let remainingEdits = 12;
    let remainingCommands = 6;
    const build = (paths: readonly string[], command?: WorkerEditor["verification"],
      observe?: Pending["observe"], active = () => true, inherited?: TransferAction): WorkerEditor => {
      const reads = new Set<string>();
      // The assignment already excludes case aliases. Exact subset checks
      // keep every fork and pending parent write on those same path keys.
      const busy = new Set<string>();
      let owner: ObservedDelegation | undefined;
      let transfer: TransferAction | undefined;
      let used = false;
      return {
        paths, verification: command,
        fork: (subset, report) => {
          const parsed = LocalSubagentAssignmentSchema.shape.owned_paths.unwrap().safeParse(subset);
          if (!active() || this.closed || !parsed.success || new Set(parsed.data).size !== parsed.data.length ||
              parsed.data.some(path => !paths.includes(path)))
            return { error: "Choose distinct files within your active assignment. No worker started." };
          const owned = parsed.data;
          if (owned.some(path => busy.has(path)))
            return { error: "An assigned file is already reserved for editing. Choose disjoint paths. No worker started." };
          let released = false;
          const editor = build(owned, undefined, report, () => !released, transfer);
          for (const path of owned) busy.add(path);
          return { editor, release: () => {
            if (released) return;
            released = true;
            for (const path of owned) busy.delete(path);
          } };
        },
        shell: canShell ? async (args, signal) => {
          const parsed = WorkerShellCommandSchema.safeParse(args);
          if (!active() || !owner || this.closed || signal.aborted || !parsed.success || !remainingCommands)
            return "Command unavailable or allowance exhausted. Do not retry.";
          remainingCommands--;
          return this.enqueue(owner, transfer, { toolName: "bash", input: parsed.data, shell: true }, signal, observe);
        } : undefined,
        verify: async (args, signal) => {
          if (!owner || !command || used || this.closed || signal.aborted || !noArguments.safeParse(args).success) return unverified;
          used = true;
          return this.enqueue(owner, transfer, { toolName: "bash", input: { command } }, signal);
        },
        reset: (assignment, credit) => {
          owner = assignment;
          transfer = inherited ?? credit;
          reads.clear();
        },
        read: path => { if (paths.includes(path)) reads.add(path); },
        submit: async (args, signal) => {
          const parsed = requestEdit.parameters.safeParse(args);
          if (!active() || !owner || this.closed || signal.aborted || !parsed.success || !paths.includes(parsed.data.path) ||
              parsed.data.oldText === parsed.data.newText) return denied;
          const path = parsed.data.path;
          if (busy.has(path)) return "File reserved by another edit or nested worker. Wait for settlement before editing.";
          if (!remainingEdits) return "Worker edit limit reached. Report the remaining changes to the parent.";
          if (!reads.delete(path)) return "Read the assigned file successfully before requesting an edit.";
          remainingEdits--;
          busy.add(path);
          try {
            return await this.enqueue(owner, transfer, { toolName: "edit_file", input: parsed.data }, signal, observe);
          } finally {
            busy.delete(path);
          }
        },
      };
    };
    return build(paths, verification.parse(args.verification));
  }

  private enqueue(owner: ObservedDelegation, transfer: TransferAction | undefined, action: Pending["action"], signal: AbortSignal, observe?: Pending["observe"]) {
    if (!transfer) return Promise.resolve(action.toolName === "bash" ? unverified : denied);
    return new Promise<string>(resolve => {
      const abort = () => entry.settle(action.toolName === "bash" ? unverified : denied);
      const entry: Pending = {
        owner, transfer, signal, action, observe,
        // Once claimed, the kernel withdraws pending approvals and settles
        // in-flight writes before the worker can publish its final report.
        claim: () => signal.removeEventListener("abort", abort),
        settle: value => {
          this.pending.delete(entry);
          signal.removeEventListener("abort", abort);
          resolve(value);
        },
      };
      this.pending.add(entry);
      signal.addEventListener("abort", abort, { once: true });
      this.wake?.();
    });
  }

  async duringWait<T>(ready: Promise<T>, input: ProviderCallInput, budget: ExecutionBudgetTracker, reserved: number): Promise<T> {
    if (!this.owners.size) return ready;
    let done = false;
    const finish = () => { done = true; this.wake?.(); };
    void ready.then(finish, finish);
    try {
      while (!done && !this.closed) {
        input.signal?.throwIfAborted();
        const entry = this.pending.values().next().value;
        if (!entry) {
          await new Promise<void>(resolve => { this.wake = resolve; });
          continue;
        }
        this.pending.delete(entry);
        entry.claim();
        const call = ToolCallItemContentSchema.parse({
          toolCallId: "toolcall_" + crypto.randomUUID(), toolName: entry.action.toolName,
          input: entry.action.toolName === "bash" ? entry.action.input :
            { ...entry.action.input, expectedReplacements: 1, replaceAll: false },
        });
        let applied = false;
        let output: string | undefined;
        const shell = entry.action.toolName === "bash" && entry.action.shell;
        try {
          if (input.executeWorkerAction && !entry.signal.aborted && entry.transfer(() =>
              budget.hasToolCapacity(reserved + 1) && budget.admitBatch([call.toolCallId]) === "admitted")) {
            applied = await input.executeWorkerAction(call, entry.signal, entry.owner, {
              observe: entry.observe,
              onShellOutput: shell ? value => { output = value; } : undefined,
            });
          }
        } finally {
          if (shell) {
            entry.settle(applied && output !== undefined ? output : "Command unavailable or declined. Do not retry.");
          } else if (entry.action.toolName === "bash") {
            this.checks.set(entry.owner.delegationId + " " + entry.action.input.command, applied ? "passed" : "unconfirmed");
            entry.settle(applied ? "Assigned verification succeeded." : unverified);
          } else {
            if (applied) {
              this.proposals.push({ agent_id: entry.owner.delegationId, ...entry.action.input });
              this.invalidateChecks();
            }
            entry.settle(applied ? "Private replacement applied. Verify it and report the proposal to the parent." : denied);
          }
        }
      }
      return await ready;
    } finally {
      this.wake = undefined;
    }
  }
}
