import { agentControls, workspaceAssignment, type NativeAssignment } from "../tools/NativeAgentTool.js";
import type { CloudChildControls } from "./CloudChildLoop.js";
import { NestedScheduler } from "./NestedScheduler.js";
import type { WorkspaceMode } from "./WorkerBudget.js";
import { coordination, denied, replyTokens, type BudgetReason, type WorkerWindow } from "./WorkerGrants.js";
import type { WorkerEditor } from "./WorkerEdits.js";
import { DelegationIdSchema, type JsonRecord, type LocalSubagentAssignment, type ObservedDelegation } from "@repo/platform-protocol";

export const hostedSpawn = {
  parameters: agentControls.spawn_agent.parameters.strict(),
  description: "Only when explicitly authorized, call alone to start an independent checkout. Reports arrive asynchronously. " +
    "Supply scope, rules and acceptance criteria. A worker may edit only a subset of your owned_paths. " +
    "No verification commands. Only an explicitly authorized onward share permits another hop. All work spends your remaining budget.",
};

export function nestedDenial(scope: "workspace" | "evidence", reason: BudgetReason) {
  return { scope, reason, error: "Nested " + scope + " denied (" + reason + "). No worker started." };
}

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

  reserve(parent: Pick<CloudChildControls, "budget" | "editor">, window: number | WorkerWindow,
    assignment: Pick<LocalSubagentAssignment, "budget" | "owned_paths">, observe?: Parameters<WorkerEditor["fork"]>[1],
    mode: WorkspaceMode = "interactive",
  ): WorkspaceLease | ReturnType<typeof nestedDenial> {
    if (!this.hasRoom) return nestedDenial("workspace", this.signal.aborted ? "stopped" : "scheduler_full");
    const paths = assignment.owned_paths;
    if (paths && mode === "inspection") return nestedDenial("workspace", "scope");
    const fork = paths && parent.editor?.fork(paths, observe);
    if (paths && !fork) return nestedDenial("workspace", "scope");
    if (fork && "error" in fork) return nestedDenial("workspace", "scope");
    const room = typeof window === "number" ? { ...parent.budget.remaining, steps: window } : window;
    const decision = parent.budget.tryReserveWorkspace(room, assignment.budget, mode, !!fork);
    if (!decision.ok) {
      fork?.release();
      return nestedDenial("workspace", decision.reason);
    }
    const { budget, settle } = decision.value;
    return { budget, editor: fork && { ...fork.editor, shell: undefined, verification: undefined }, settle: () => {
      fork?.release();
      settle();
    } };
  }

  bind(name: string, cloud: CloudChildControls) {
    const workspace = unwrapped.get(cloud.workspace) ?? cloud.workspace;
    if (cloud.parentDelegationId) cloud.ancestors ??= [cloud.parentDelegationId];
    cloud.progress = signal => this.progress(signal);
    cloud.workspace = {
      ...workspace,
      // Only the host can bind a checkout ID. Cancellation covers open()
      // and any outstanding operation, including a paused sender.
      register: (id, turn, controller, enqueue, nested) => {
        if (!nested || !cloud.parentDelegationId || nested.parent !== cloud.parentDelegationId || this.active.has(id) ||
            (cloud.parentTurn && !workspace.mailbox.currentOwner(cloud.parentDelegationId, cloud.parentTurn)))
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

  interrupt(args: unknown): JsonRecord {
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
  offers(parent: CloudChildControls, window: WorkerWindow) {
    const review = parent.budget.delegationDecision(window, "evidence");
    let mode: WorkspaceMode = "interactive";
    let workspace = parent.budget.delegationDecision(window, mode);
    if (!workspace.ok && !this.running && parent.budget.canOfferWorkspace(window, "inspection")) {
      mode = "inspection";
      workspace = { ok: true, value: undefined };
    }
    if (!this.hasRoom) workspace = denied(this.signal.aborted ? "stopped" : "scheduler_full");
    if (parent.local && !parent.localWorkspace) workspace = denied("checkout_unavailable");
    const { delegations, depth } = parent.budget.partition;
    const lastHop = workspace.ok && mode === "interactive" && delegations === 1 && depth === 1;
    // A read, a separate message to this owner and synthesis need the same
    // window as read/edit/synthesis. Protect it from the launch response.
    // Actual reservation still intersects live capacity and requested limits.
    const reserveForMail = lastHop && parent.budget.canOfferImplementation(window)
      ? coordination.output_tokens + 3 * replyTokens : 0;
    const guidance = (workspace.ok ? mode === "inspection"
      ? " Only a blocking read-only inspection fits. No edits, messaging or onward grants."
      : lastHop
        ? " One delegation remains. A checkout and an evidence review spend the same slot. Omit onward grants." +
          (reserveForMail
            ? " For a read and parent message allow at least 3 steps, 2 tools and 768 output tokens. Send separately."
            : " Capacity for both a read and a separate parent message is unavailable.")
        : " Workspace assignments run asynchronously."
      : " spawn_agent unavailable: " + workspace.reason + ".") +
      (review.ok ? "" : " spawn_agents unavailable: " + review.reason + ".");
    return { review, workspace, mode, guidance, reserveForMail };
  }

  launch(parent: CloudChildControls, owner: ObservedDelegation, input: unknown, window: WorkerWindow,
    run: (task: NativeAssignment, cloud: CloudChildControls) => Promise<unknown>,
    mode: WorkspaceMode, observe: Parameters<WorkerEditor["fork"]>[1]) {
    const parsed = hostedSpawn.parameters.safeParse(input);
    if (!parsed.success) return nestedDenial("workspace", "invalid_grant");
    const { name, role, budget, owned_paths, verification } = parsed.data;
    const lineage = parent.ancestors ?? [];
    if (owner.parentDelegationId !== parent.parentDelegationId || lineage.at(-1) !== parent.parentDelegationId ||
        lineage.includes(owner.delegationId) || owner.childTurnId !== owner.delegationId + "_" + parent.generation)
      return nestedDenial("workspace", "invalid_owner");
    if (lineage.length >= 2 || parent.inspectionOnly) return nestedDenial("workspace", "depth");
    if (parent.local && !parent.localWorkspace) return nestedDenial("workspace", "checkout_unavailable");
    if (verification || (role === "worker" ? !parent.editor || !owned_paths : owned_paths !== undefined))
      return nestedDenial("workspace", "scope");
    const lease = this.reserve(parent, window, { owned_paths, budget }, observe, mode);
    if ("error" in lease) return lease;
    this.start(lease, async (childBudget, signal) => {
      const workspace = parent.local ? parent.localWorkspace!(owner, lease.editor, signal) : parent.workspace;
      if (parent.local && (workspace === parent.workspace || workspace.mailbox !== parent.workspace.mailbox))
        throw new Error("Invalid local descendant lease");
      let retire: (() => Promise<void>) | undefined;
      let failed: { cause: unknown } | undefined;
      try {
        const child = this.bind(name, {
          parentDelegationId: owner.delegationId, parentTurn: owner.childTurnId, ancestors: [...lineage, owner.delegationId],
          local: parent.local, generation: 1, editor: lease.editor, inbox: [], inspectionOnly: mode === "inspection",
          budget: childBudget, reserve: parent.reserve, steps: childBudget.remaining.steps, workspace,
          canInspect: parent.canInspect, admit: parent.admit, countStep: parent.countStep,
          messagingCurrent: parent.messagingCurrent, liveWindow: parent.liveWindow,
          assertActionLease: parent.assertActionLease,
        });
        if (!parent.local) {
          // Wrap only this child's bound workspace. A deeper fork unwraps it
          // and records its own gateway-issued checkout independently.
          const { open, closeWorker } = child.workspace;
          if (!closeWorker) throw new Error("Nested checkout retirement unavailable");
          child.workspace.open = async (id, lifetime, assignment) => {
            await open(id, lifetime, assignment);
            retire = () => closeWorker(id);
          };
        }
        return await run(workspaceAssignment(parsed.data), child);
      } catch (cause) {
        failed = { cause };
        throw cause;
      } finally {
        if (parent.local) await workspace.close();
        else if (retire) {
          try {
            await retire();
          } catch (cause) {
            throw new AggregateError(failed ? [failed.cause, cause] : [cause], "Nested checkout retirement failed");
          }
        }
      }
    });
    return { name, status: "scheduled" };
  }
}
