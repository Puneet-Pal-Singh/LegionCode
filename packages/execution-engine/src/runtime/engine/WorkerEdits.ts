import { LocalSubagentAssignmentSchema, ToolCallItemContentSchema } from "@repo/platform-protocol";
import type { ProviderCallInput } from "@repo/runtime-kernel";
import { z } from "zod";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import type { ExecutionBudgetTracker } from "./NativeProviderStepBudget.js";

export const requestEdit = {
  description: "Request one exact replacement in an assigned file. Read the file first. Wait for confirmation before reporting changes. Do not retry a denial.",
  parameters: z.object({
    path: z.string().min(1).max(500),
    oldText: z.string().min(1).max(16000),
    newText: z.string().max(16000),
  }).strict(),
};

export type WorkerEditor = {
  paths: readonly string[];
  read: (path: string) => void;
  reset: () => void;
  submit: (args: unknown, signal: AbortSignal) => Promise<string>;
};

type Pending = {
  input: z.infer<typeof requestEdit.parameters>;
  signal: AbortSignal;
  settle: (value: string) => void;
};

const denied = "Edit unavailable or declined. Do not retry. Report the limitation.";

/** Per-parent ownership. Only the parent wait loop may run a queued edit.
 * Child model calls and reads can overlap, approvals and writes cannot. */
export class WorkerEdits {
  private readonly owners = new Set<string>();
  private readonly pending = new Set<Pending>();
  private wake?: () => void;

  private closed = false;

  close() {
    this.closed = true;
    for (const entry of this.pending) entry.settle(denied);
    this.wake?.();
  }

  accepts(batch: readonly Record<string, unknown>[], enabled: boolean) {
    const taken = new Set(this.owners);
    for (const args of batch) {
      if (args.role !== "worker") {
        if (args.owned_paths !== undefined) return false;
        continue;
      }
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

  assign(args: Record<string, unknown>): WorkerEditor | undefined {
    if (args.role !== "worker") return;
    if (!this.accepts([args], true)) throw new Error("Worker requires exclusive file ownership");
    const paths = LocalSubagentAssignmentSchema.shape.owned_paths.parse(args.owned_paths)!;
    for (const path of paths) this.owners.add(path.toLowerCase());
    const reads = new Set<string>();
    return {
      paths,
      reset: () => reads.clear(),
      read: path => { if (paths.includes(path)) reads.add(path); },
      submit: async (args, signal) => {
        const parsed = requestEdit.parameters.safeParse(args);
        if (this.closed || signal.aborted || !parsed.success || !paths.includes(parsed.data.path) ||
            parsed.data.oldText === parsed.data.newText) return denied;
        if (!reads.delete(parsed.data.path)) return "Read the assigned file successfully before requesting an edit.";
        return new Promise<string>(resolve => {
          const abort = () => entry.settle(denied);
          const entry: Pending = {
            signal, input: parsed.data,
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
      },
    };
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
        const call = ToolCallItemContentSchema.parse({
          toolCallId: "toolcall_" + crypto.randomUUID(), toolName: "edit_file",
          input: { ...entry.input, expectedReplacements: 1, replaceAll: false },
        });
        let applied = false;
        try {
          if (input.executeWorkerAction && !entry.signal.aborted && budget.hasToolCapacity(reserved + 1) &&
              budget.admitBatch([call.toolCallId]) === "admitted") {
            applied = await input.executeWorkerAction(call, entry.signal);
          }
        } finally {
          entry.settle(applied ? "Replacement applied. Verify the file." : denied);
        }
      }
      return await ready;
    } finally {
      this.wake = undefined;
    }
  }
}
