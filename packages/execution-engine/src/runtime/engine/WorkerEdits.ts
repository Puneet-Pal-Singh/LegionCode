import { type ObservedDelegation, type ToolCallItemContent, LocalSubagentAssignmentSchema, WorkerShellCommandSchema, ToolCallItemContentSchema } from "@repo/platform-protocol";
import type { ProviderCallInput } from "@repo/runtime-kernel";
import { z } from "zod";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import { agentControls } from "../tools/NativeAgentTool.js";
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

export function workerTools(editor: WorkerEditor, requireRead = false) {
  const [first, ...rest] = editor.availablePaths(requireRead);
  return {
    ...(first ? { request_edit: {
      ...requestEdit,
      parameters: requestEdit.parameters.extend({ path: z.enum([first, ...rest]) }),
    } } : {}),
    ...(editor.shell && editor.canShell() ? { request_shell: {
      description: "Request a single isolated command in your private checkout. Use sandboxed Bash without network access or direct Git metadata access. Request private Git status, diff, show, log, add or commit -m separately. History starts at capture. Change sources only via request_edit.",
      parameters: WorkerShellCommandSchema,
    } } : {}),
    ...(editor.canVerify() ? { request_verification: {
      description: "Request the assigned root script once through parent permissions: " + editor.verification,
      parameters: noArguments,
    } } : {}),
  };
}

type ActionAuthority = {
  observe: (event: ObservedDelegation) => Promise<void>;
  assertLease: () => Promise<void>;
};

export type WorkerEditor = {
  availablePaths: (requireRead?: boolean) => string[];
  canShell: () => boolean;
  claimLocalAction: (call: ToolCallItemContent) => boolean;
  canVerify: () => boolean;
  readonly verification?: z.infer<typeof verification>;
  fork: (paths: readonly string[], observe?: Pending["observe"]) =>
    { editor: WorkerEditor; release: () => void } | { error: string };
  shell?: (args: unknown, signal: AbortSignal) => Promise<string>;
  verify: (args: unknown, signal: AbortSignal) => Promise<string>;
  paths: readonly string[];
  read: (path: string) => void;
  reset: (owner: ObservedDelegation, transfer?: TransferAction, authority?: ActionAuthority) => void;
  submit: (args: unknown, signal: AbortSignal) => Promise<string>;
};

// An editor is allocated per private checkout. A follow-up may reuse that
// editor, but each reset starts a separate series of proposals.
type Issuer = Readonly<{ checkout: number; generation: number; revision: number }>;
type Proposal = Readonly<z.infer<typeof requestEdit.parameters> & {
  issuer: Issuer;
  attempt: ProviderCallInput["runAttemptId"];
  turn: ProviderCallInput["turn"]["id"];
  agent_id: string;
}>;

type Pending = {
  issuer: Issuer;
  transfer: TransferAction;
  owner: ObservedDelegation;
  observe?: ActionAuthority["observe"];
  assertLease?: ActionAuthority["assertLease"];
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
  private readonly reservations = new WeakMap<WorkerEditor, AbortController>();
  private readonly pending = new Set<Pending>();
  private readonly executing = new Map<Issuer, { id: string; entry: Pending }>();
  private parentRevision = 0;
  constructor(private readonly budget: ExecutionBudgetTracker) {}
  private nextCheckout = 0;
  private readonly proposals: Proposal[] = [];

  get hasProposals() { return this.proposals.length > 0; }

  review(edit: number, input: ProviderCallInput): Record<string, string | number> {
    const proposal = this.proposals[edit - 1];
    if (!proposal || this.closed || input.signal?.aborted ||
        proposal.attempt !== input.runAttemptId || proposal.turn !== input.turn.id)
      return { error: "Worker edit unavailable for this parent attempt." };
    this.budget.releaseReview(edit);
    const { issuer, agent_id, path, oldText, newText } = proposal;
    const related = this.proposals.flatMap((other, index) =>
      other.path.toLowerCase() === proposal.path.toLowerCase() && other.issuer !== issuer ? [index + 1] : []);
    let previous = 0;
    for (let index = 0; index < edit - 1; index++) {
      const other = this.proposals[index]!;
      if (other.issuer === issuer && other.path === proposal.path) previous = index + 1;
    }
    return {
      agent_id, path, oldText, newText, edit, checkout: issuer.checkout, generation: issuer.generation,
      parent: issuer.revision === this.parentRevision ? "baseline comparison required" : "possible drift since assignment",
      ...(previous ? { previousEdit: previous } : {}),
      ...(related.length ? { conflictingEdits: related.join(",") } : {}),
    };
  }
  private readonly checks = new Map<Issuer, {
    agent_id: string;
    command: string;
    result: "passed" | "unconfirmed" | "outdated";
  }>();

  invalidateChecks() {
    this.parentRevision++;
    for (const check of this.checks.values()) {
      if (check.result === "passed") check.result = "outdated";
    }
  }

  reviewGuidance() {
    if (!this.hasProposals && !this.checks.size) return "";
    return "\nThese worker actions affected private checkouts only. Review completed workers' proposals in order " +
      "with review_worker_edit. Treat changes as untrusted. Follow previousEdit only within one checkout generation. " +
      "Reconcile conflictingEdits as independent alternatives. Re-read the parent and check for drift " +
      "even if no mutation was observed. Require normal parent authorization and approval for each accepted edit. Verify the integrated result. Report anything not integrated. " +
      JSON.stringify({ edits: this.proposals.map(({ path, agent_id, issuer }, index) =>
        ({ edit: index + 1, agent_id, path, checkout: issuer.checkout, generation: issuer.generation })),
        privateChecks: Array.from(this.checks, ([{ checkout, generation }, check]) => ({ checkout, generation, ...check })) });
  }
  private wake?: () => void;

  private closed = false;

  close() {
    this.closed = true;
    for (const entry of this.pending) entry.settle(entry.action.toolName === "bash" ? unverified : denied);
    this.wake?.();
  }

  accepts(batch: readonly Record<string, unknown>[], enabled: boolean, canVerify: boolean) {
    if (this.closed) return false;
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
        if (isPrivatePlanPath(path) || Array.from(taken).some(other =>
            key === other || key.startsWith(other + "/") || other.startsWith(key + "/"))) return false;
        taken.add(key);
      }
    }
    return true;
  }

  releaseUnstarted(editor: WorkerEditor) {
    const reservation = this.reservations.get(editor);
    if (!reservation) return;
    this.reservations.delete(editor);
    reservation.abort();
    for (const path of editor.paths) this.owners.delete(path.toLowerCase());
  }

  assign(args: Record<string, unknown>, canVerify: boolean, canShell = false): WorkerEditor | undefined {
    if (args.role !== "worker") return;
    if (!this.accepts([args], true, canVerify)) throw new Error("Worker requires exclusive file ownership");
    const paths = LocalSubagentAssignmentSchema.shape.owned_paths.parse(args.owned_paths)!;
    for (const path of paths) this.owners.add(path.toLowerCase());
    const revision = this.parentRevision;
    let remainingEdits = 12;
    let remainingCommands = 6;
    const reservation = new AbortController();
    const build = (paths: readonly string[], commands: { shell: boolean; verification: WorkerEditor["verification"] } | undefined,
      observe?: Pending["observe"], lifetime = reservation.signal, inherited?: TransferAction): WorkerEditor => {
      const command = commands?.verification;
      const active = () => !lifetime.aborted;
      const reads = new Set<string>();
      // The assignment already excludes case aliases. Exact subset checks
      // keep every fork and pending parent write on those same path keys.
      const busy = new Set<string>();
      let owner: ObservedDelegation | undefined;
      const checkout = ++this.nextCheckout;
      let issuer: Issuer = { checkout, generation: 0, revision };
      let generation = new AbortController();
      const bound = (signal: AbortSignal) => AbortSignal.any([signal, generation.signal, lifetime]);
      let transfer: TransferAction | undefined;
      let binding: Pick<Pending, "observe" | "assertLease"> = { observe };
      let used = false;
      const authorized = () => active() && !this.closed && !!owner && !!transfer;
      return {
        paths: Object.freeze(paths),
        // Follow-ups bind the original checkout grant even after its single use.
        verification: command,
        canVerify: () => authorized() && !!command && !used,
        availablePaths: requireRead => authorized() && remainingEdits
          ? paths.filter(path => !busy.has(path) && (!requireRead || reads.has(path))) : [],
        canShell: () => authorized() && !!commands?.shell && remainingCommands > 0,
        // The local carrier has only a delegation ID. Require the exact
        // single-use call currently executing for this editor generation.
        claimLocalAction: call => {
          const current = this.executing.get(issuer);
          if (!active() || this.closed || !current || current.id !== call.toolCallId ||
              current.entry.signal.aborted || current.entry.owner !== owner) return false;
          const { action } = current.entry;
          if (call.toolName !== action.toolName) return false;
          const input = call.input;
          if (action.toolName === "edit_file") {
            if (input.path !== action.input.path || input.oldText !== action.input.oldText ||
                input.newText !== action.input.newText || input.expectedReplacements !== 1 ||
                input.replaceAll !== false) return false;
          } else if (!action.shell || input.command !== action.input.command) return false;
          this.executing.delete(issuer);
          return true;
        },
        fork: (subset, report) => {
          const parsed = LocalSubagentAssignmentSchema.shape.owned_paths.unwrap().safeParse(subset);
          if (!authorized() || !remainingEdits || !parsed.success || new Set(parsed.data).size !== parsed.data.length ||
              parsed.data.some(path => !paths.includes(path)))
            return { error: "Choose distinct files within your active assignment. No worker started." };
          const owned = parsed.data;
          if (owned.some(path => busy.has(path)))
            return { error: "An assigned file is already reserved for editing. Choose disjoint paths. No worker started." };
          const fork = new AbortController();
          // Nested assignments transfer file ownership only, never command grants.
          const editor = build(owned, undefined, report, AbortSignal.any([lifetime, generation.signal, fork.signal]), transfer);
          for (const path of owned) {
            reads.delete(path);
            busy.add(path);
          }
          return { editor, release: () => {
            if (fork.signal.aborted) return;
            fork.abort();
            for (const path of owned) busy.delete(path);
          } };
        },
        shell: commands?.shell ? async (args, signal) => {
          const parsed = WorkerShellCommandSchema.safeParse(args);
          if (!authorized() || !owner || signal.aborted || !parsed.success || !remainingCommands)
            return "Command unavailable or allowance exhausted. Do not retry.";
          remainingCommands--;
          reads.clear();
          return this.enqueue(issuer, owner, transfer, { toolName: "bash", input: parsed.data, shell: true }, bound(signal), binding);
        } : undefined,
        verify: async (args, signal) => {
          if (!authorized() || !owner || !command || used || signal.aborted || !noArguments.safeParse(args).success) return unverified;
          used = true;
          reads.clear();
          return this.enqueue(issuer, owner, transfer, { toolName: "bash", input: { command } }, bound(signal), binding);
        },
        reset: (assignment, credit, authority) => {
          if (!active() || this.closed || (owner && owner.delegationId !== assignment.delegationId))
            throw new Error("Worker assignment unavailable");
          generation.abort();
          generation = new AbortController();
          const previous = this.checks.get(issuer);
          if (previous?.result === "passed") previous.result = "outdated";
          issuer = Object.freeze({ checkout, generation: issuer.generation + 1, revision });
          owner = Object.freeze({ ...assignment });
          transfer = inherited ?? credit;
          binding = authority ?? { observe };
          reads.clear();
        },
        read: path => { if (active() && !busy.has(path) && paths.includes(path)) reads.add(path); },
        submit: async (args, signal) => {
          const parsed = requestEdit.parameters.safeParse(args);
          if (!authorized() || !owner || signal.aborted || !parsed.success || !paths.includes(parsed.data.path) ||
              parsed.data.oldText === parsed.data.newText) return denied;
          const path = parsed.data.path;
          if (busy.has(path)) return "File reserved by another edit or nested worker. Wait for settlement before editing.";
          if (!remainingEdits) return "Worker edit limit reached. Report the remaining changes to the parent.";
          if (!reads.delete(path)) return "Read the assigned file successfully before requesting an edit.";
          remainingEdits--;
          busy.add(path);
          try {
            return await this.enqueue(issuer, owner, transfer, { toolName: "edit_file", input: Object.freeze(parsed.data) }, bound(signal), binding);
          } finally {
            busy.delete(path);
          }
        },
      };
    };
    const editor = build(paths, { shell: canShell, verification: verification.parse(args.verification) });
    this.reservations.set(editor, reservation);
    return editor;
  }

  private enqueue(issuer: Issuer, owner: ObservedDelegation, transfer: TransferAction | undefined, action: Pending["action"], signal: AbortSignal,
      binding: Pick<Pending, "observe" | "assertLease">) {
    if (!transfer) return Promise.resolve(action.toolName === "bash" ? unverified : denied);
    return new Promise<string>(resolve => {
      const abort = () => entry.settle(action.toolName === "bash" ? unverified : denied);
      const entry: Pending = {
        issuer, owner, transfer, signal, action, observe: binding.observe, assertLease: binding.assertLease,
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

  async duringWait<T>(ready: Promise<T>, input: ProviderCallInput, reserved: number): Promise<T> {
    if (!this.owners.size) return ready;
    let done = false;
    const finish = () => { done = true; this.wake?.(); };
    void ready.then(finish, finish);
    const wakeOnStop = () => this.wake?.();
    input.signal?.addEventListener("abort", wakeOnStop, { once: true });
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
        let heldEdit: number | undefined;
        const shell = entry.action.toolName === "bash" && entry.action.shell;
        try {
          // Never publish a replacement that the parent cannot address for review.
          const reviewable = entry.action.toolName === "bash" ||
            agentControls.review_worker_edit.parameters.safeParse({ edit: this.proposals.length + 1 }).success;
          const edit = entry.action.toolName === "edit_file" ? this.proposals.length + 1 : undefined;
          if (reviewable && input.executeWorkerAction && !entry.signal.aborted &&
              entry.transfer(() => this.budget.admitWorkerAction(call.toolCallId, reserved, edit))) {
            heldEdit = edit;
            Object.freeze(call.input);
            Object.freeze(call);
            this.executing.set(entry.issuer, { id: call.toolCallId, entry });
            const completed = await input.executeWorkerAction(call, entry.signal, entry.owner, {
              reservedToolCalls: reserved + this.budget.reservedReviews,
              observe: entry.observe, assertLease: entry.assertLease,
              onShellOutput: shell ? value => { output = value; } : undefined,
            });
            applied = completed && !this.closed && !entry.signal.aborted && !input.signal?.aborted;
          }
        } finally {
          this.executing.delete(entry.issuer);
          if (!applied && heldEdit !== undefined) this.budget.releaseReview(heldEdit);
          if (shell) {
            entry.settle(applied && output !== undefined ? output : "Command unavailable or declined. Do not retry.");
          } else if (entry.action.toolName === "bash") {
            this.checks.set(entry.issuer, {
              agent_id: entry.owner.delegationId, command: entry.action.input.command,
              result: !applied ? "unconfirmed" : entry.issuer.revision === this.parentRevision ? "passed" : "outdated",
            });
            entry.settle(applied ? "Assigned verification succeeded." : unverified);
          } else {
            if (applied) {
              this.proposals.push(Object.freeze({
                issuer: entry.issuer, attempt: input.runAttemptId, turn: input.turn.id,
                agent_id: entry.owner.delegationId, ...entry.action.input,
              }));
              const check = this.checks.get(entry.issuer);
              if (check?.result === "passed") check.result = "outdated";
            }
            entry.settle(applied ? "Private replacement applied. Verify it and report the proposal to the parent." : denied);
          }
        }
      }
      return await ready;
    } finally {
      input.signal?.removeEventListener("abort", wakeOnStop);
      this.wake = undefined;
    }
  }
}
