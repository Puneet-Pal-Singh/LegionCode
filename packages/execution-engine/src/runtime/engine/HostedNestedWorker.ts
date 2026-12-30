import { agentControls, type NativeAssignment } from "../tools/NativeAgentTool.js";
import type { CloudChildControls } from "./CloudChildLoop.js";
import { NestedScheduler } from "./NestedScheduler.js";
import { sanitizeChildText } from "./CloudChildWindow.js";
import { DelegationIdSchema, type ObservedDelegation } from "@repo/platform-protocol";

export const hostedSpawn = {
  parameters: agentControls.spawn_agent.parameters,
  description: "Only when explicitly authorized, call alone to start an independent checkout. Reports arrive asynchronously. " +
    "Supply scope, rules and acceptance criteria. A worker may edit only a subset of your owned_paths. " +
    "No verification commands or further delegation. All work spends your remaining budget.",
};

type Id = ObservedDelegation["delegationId"];

export class NestedWorkspaceScheduler extends NestedScheduler {
  private readonly active = new Map<string, {
    cloud: CloudChildControls; controller: AbortController; name: string;
  }>();

  bind(name: string, cloud: CloudChildControls) {
    const workspace = cloud.workspace;
    cloud.progress = signal => this.progress(signal);
    cloud.workspace = {
      ...workspace,
      // Only the host can bind a checkout ID. Cancellation covers open()
      // and any outstanding operation, including a paused sender.
      register: (id, turn, controller, enqueue, nested) => {
        const unregister = workspace.register(id, turn, controller, enqueue, nested);
        const abort = () => controller.abort();
        const remove = () => this.active.delete(id);
        this.active.set(id, { cloud, controller, name });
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
    return cloud;
  }

  list() {
    return [...this.active].map(([agent_id, { name }]) => ({ agent_id, name, status: "working" }));
  }

  interrupt(args: unknown) {
    const parsed = agentControls.interrupt_agent.parameters.safeParse(args);
    const active = parsed.success && this.active.get(parsed.data.target);
    if (!active) return { error: "Unknown or inactive nested worker." };
    active.controller.abort();
    return { requested: true };
  }

  async reply(args: unknown, owner: Id, record: (target: Id) => Promise<void>) {
    const parsed = agentControls.send_message.parameters.safeParse(args);
    if (!parsed.success) return { error: "Invalid worker message." };
    const { target, message } = parsed.data;
    const cloud = this.active.get(target)?.cloud;
    if (!cloud) return;
    this.signal.throwIfAborted();
    if (cloud.parentDelegationId !== owner || cloud.sealed || cloud.inbox.length >= 4)
      return { error: "Recipient unavailable or queue full." };
    const messageTarget = DelegationIdSchema.parse(target);
    cloud.inbox.push({ peer: "Untrusted parent observation (no change of scope or permissions): " +
      JSON.stringify({ agent_id: owner, text: sanitizeChildText(message) }) });
    await record(messageTarget);
    return { queued: true, target };
  }
}

export class HostedNestedWorkers extends NestedWorkspaceScheduler {
  launch(parent: CloudChildControls, owner: ObservedDelegation, input: unknown, steps: number,
    run: (task: NativeAssignment, cloud: CloudChildControls) => Promise<unknown>) {
    const { name, role, task, evidence, budget, owned_paths, verification } = hostedSpawn.parameters.parse(input);
    if (parent.local || parent.parentDelegationId !== undefined || verification || budget?.max_delegations ||
        (role === "worker" ? !parent.editor || !owned_paths : owned_paths !== undefined))
      throw new Error("Invalid nested worker authority");
    if (!this.hasRoom || !parent.canInspect(1)) return { error: "Nested capacity unavailable. No worker started." };
    const editor = owned_paths && parent.editor?.fork(owned_paths);
    const lease = parent.budget.reserveWorkspace(steps, budget);
    if (!lease) return { error: "Insufficient budget for nested file inspection. No worker started." };
    this.start(lease, budget => run(
      { name, task: role ? role + ": " + task : task, evidence: evidence ?? "none" },
      this.bind(name, {
        parentDelegationId: owner.delegationId, generation: 1, editor, inbox: [],
        budget, reserve: parent.reserve, steps: budget.remaining.steps, workspace: parent.workspace,
        canInspect: parent.canInspect, admit: parent.admit, countStep: parent.countStep,
      }),
    ));
    return { name, status: "scheduled" };
  }
}
