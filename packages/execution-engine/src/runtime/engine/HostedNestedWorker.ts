import { agentControls, type NativeAssignment } from "../tools/NativeAgentTool.js";
import type { CloudChildControls } from "./CloudChildLoop.js";
import { NestedScheduler } from "./NestedScheduler.js";
import type { WorkerEditor } from "./WorkerEdits.js";
import { DelegationIdSchema, type JsonRecord, type LocalSubagentAssignment, type ObservedDelegation } from "@repo/platform-protocol";

export const hostedSpawn = {
  parameters: agentControls.spawn_agent.parameters,
  description: "Only when explicitly authorized, call alone to start an independent checkout. Reports arrive asynchronously. " +
    "Supply scope, rules and acceptance criteria. A worker may edit only a subset of your owned_paths. " +
    "No verification commands or further delegation. All work spends your remaining budget.",
};

type Id = ObservedDelegation["delegationId"];
type WorkspaceLease = NonNullable<ReturnType<CloudChildControls["budget"]["reserveWorkspace"]>> & {
  editor?: WorkerEditor;
};

// A grandchild must register with the host exactly once, without also
// entering the grandparent scheduler's control or message namespace.
const unwrapped = new WeakMap<CloudChildControls["workspace"], CloudChildControls["workspace"]>();

export class NestedWorkspaceScheduler extends NestedScheduler {
  private readonly active = new Map<string, {
    cloud: CloudChildControls; controller: AbortController; name: string; turn: string;
  }>();

  reserve(parent: Pick<CloudChildControls, "budget" | "editor">, steps: number,
    assignment: Pick<LocalSubagentAssignment, "budget" | "owned_paths">, observe?: Parameters<WorkerEditor["fork"]>[1],
  ): WorkspaceLease | { error: string } {
    if (!this.hasRoom) return { error: "Nested capacity unavailable. No worker started." };
    const paths = assignment.owned_paths;
    const fork = paths && parent.editor?.fork(paths, observe);
    if (paths && !fork) return { error: "No editor available. No worker started." };
    if (fork && "error" in fork) return fork;
    // Refuse conflicts before spending a delegation. Transfer the path claim
    // to the scheduler's settlement hook only after budget admission.
    let lease;
    try {
      lease = parent.budget.reserveWorkspace(steps, assignment.budget);
    } finally {
      if (!lease) fork?.release();
    }
    if (!lease) return { error: "Insufficient nested budget. No worker started." };
    const { budget, settle } = lease;
    return { budget, editor: fork?.editor, settle: () => {
      fork?.release();
      settle();
    } };
  }

  bind(name: string, cloud: CloudChildControls) {
    const workspace = unwrapped.get(cloud.workspace) ?? cloud.workspace;
    cloud.progress = signal => this.progress(signal);
    cloud.workspace = {
      ...workspace,
      // Only the host can bind a checkout ID. Cancellation covers open()
      // and any outstanding operation, including a paused sender.
      register: (id, turn, controller, enqueue, nested) => {
        if (!nested || nested.parent !== cloud.parentDelegationId || this.active.has(id))
          throw new Error("Invalid nested owner or duplicate registration");
        const unregister = workspace.register(id, turn, controller, enqueue, nested);
        const abort = () => controller.abort();
        const remove = () => {
          if (this.active.get(id)?.controller === controller) this.active.delete(id);
        };
        this.active.set(id, { cloud, controller, name, turn });
        controller.signal.addEventListener("abort", remove, { once: true });
        if (this.signal.aborted) abort();
        else this.signal.addEventListener("abort", abort, { once: true });
        return () => {
          this.signal.removeEventListener("abort", abort);
          controller.signal.removeEventListener("abort", remove);
          remove();
          return unregister();
        };
      },
    };
    unwrapped.set(cloud.workspace, workspace);
    return cloud;
  }

  list() {
    return [...this.active].flatMap(([agent_id, { cloud, controller, name, turn }]) =>
      !controller.signal.aborted && cloud.parentDelegationId && cloud.directed &&
      cloud.workspace.mailbox.nestedActive(agent_id, turn, cloud.parentDelegationId, cloud.directed)
        ? [{ agent_id, name, status: "working" }] : []);
  }

  interrupt(args: unknown) {
    const parsed = agentControls.interrupt_agent.parameters.safeParse(args);
    const active = parsed.success && this.active.get(parsed.data.target);
    if (!active) return { error: "Unknown or inactive nested worker." };
    active.controller.abort();
    return { requested: true };
  }

  async reply(args: unknown, owner: Id, record: (target: Id) => Promise<void>,
    sender?: { childTurnId: string; callId: string }): Promise<JsonRecord | undefined> {
    const parsed = agentControls.send_message.parameters.safeParse(args);
    if (!parsed.success) return { error: "Invalid worker message." };
    const mailbox = this.active.values().next().value?.cloud.workspace.mailbox;
    const resolved = mailbox?.resolveChild(owner, parsed.data.target);
    if (resolved === "ambiguous") return { error: "Ambiguous worker name. Use an ID." };
    const target = resolved ?? parsed.data.target;
    const cloud = this.active.get(target)?.cloud;
    if (!cloud) return;
    this.signal.throwIfAborted();
    const unavailable = { error: "Recipient unavailable or queue full." };
    if (cloud.parentDelegationId !== owner) return unavailable;
    const messageTarget = DelegationIdSchema.parse(target);
    if (!sender || !cloud.directed) return unavailable;
    return cloud.workspace.mailbox.sendToNested(owner, sender.childTurnId, messageTarget, cloud.directed,
      sender.callId, { ...parsed.data, target }, () => !this.signal.aborted && this.active.get(target)?.cloud === cloud,
      () => record(messageTarget));
  }
}

export class HostedNestedWorkers extends NestedWorkspaceScheduler {
  launch(parent: CloudChildControls, owner: ObservedDelegation, input: unknown, steps: number,
    run: (task: NativeAssignment, cloud: CloudChildControls) => Promise<unknown>) {
    const { name, role, task, evidence, budget, owned_paths, verification } = hostedSpawn.parameters.parse(input);
    if (parent.local || parent.parentDelegationId !== undefined || verification || budget?.max_delegations ||
        (role === "worker" ? !parent.editor || !owned_paths : owned_paths !== undefined))
      throw new Error("Invalid nested worker authority");
    if (!parent.canInspect(1)) return { error: "Nested capacity unavailable. No worker started." };
    const lease = this.reserve(parent, steps, { owned_paths, budget });
    if ("error" in lease) return lease;
    this.start(lease, budget => run(
      { name, task: role ? role + ": " + task : task, evidence: evidence ?? "none" },
      this.bind(name, {
        parentDelegationId: owner.delegationId, generation: 1, editor: lease.editor, inbox: [],
        budget, reserve: parent.reserve, steps: budget.remaining.steps, workspace: parent.workspace,
        canInspect: parent.canInspect, admit: parent.admit, countStep: parent.countStep,
      }),
    ));
    return { name, status: "scheduled" };
  }
}
