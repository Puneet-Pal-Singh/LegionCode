import type { ObservedDelegation } from "@repo/platform-protocol";
import type { WorkerMailbox } from "./WorkerMailbox.js";

type Id = ObservedDelegation["delegationId"];

// One direct generation. A gateway reservation precedes the public start,
// but grants no access until both the start and live connection agree.
export class HostedWorkerTree {
  private rootStarted = false;
  private readonly checkouts = new Map<Id, Id>();
  private readonly open = new Map<Id, ObservedDelegation>();

  constructor(
    private readonly root: Id,
    private readonly generation: number,
    private readonly mailbox: WorkerMailbox,
    private readonly seen: Set<string>,
  ) {}

  private active(child: Id, owner: Id) {
    return this.checkouts.get(child) === owner && this.open.get(child)?.parentDelegationId === owner &&
      this.mailbox.nestedActive(child, child + "_1", owner);
  }

  private assertOwner(owner: Id) {
    if (!this.open.has(this.root) || (owner !== this.root && !this.active(owner, this.root)))
      throw new Error("Inactive hosted worker parent");
  }

  reserve(owner: Id, child: Id) {
    this.assertOwner(owner);
    if (child === this.root || child === owner || this.seen.has(child) || this.checkouts.has(child))
      throw new Error("Invalid nested checkout");
    this.checkouts.set(child, owner);
  }

  // The host checks the direct lease on every call. A second hop must
  // additionally prove both physical leases along this exact branch.
  path(child: Id): Id[] {
    if (child === this.root && this.open.has(child)) return [child];
    const owner = this.checkouts.get(child);
    if (!owner || !this.active(child, owner)) throw new Error("Inactive hosted checkout");
    this.assertOwner(owner);
    return owner === this.root ? [child] : [owner, child];
  }

  validate(event: ObservedDelegation) {
    const { delegationId: child, parentDelegationId: owner, childTurnStarted, childTurnId } = event;
    const direct = child === this.root;
    if (event.provider !== "native" || event.cloudPreview !== undefined || event.reportedReply ||
        (event.cloudTask !== undefined && event.cloudTask !== "Private worker assignment") ||
        childTurnId !== child + "_" + (direct ? this.generation : 1) ||
        (direct ? owner !== undefined : !owner || owner === child))
      throw new Error("Invalid hosted worker observation");

    if (childTurnStarted) {
      if (event.status !== "working" || (direct && this.rootStarted))
        throw new Error("Invalid worker start");
      if (direct) this.rootStarted = true;
      if (owner) {
        this.assertOwner(owner);
        const checkoutOwner = this.checkouts.get(child);
        if (this.seen.has(child) || (event.cloudTask ? checkoutOwner !== owner : checkoutOwner !== undefined))
          throw new Error("Invalid descendant registration");
        this.seen.add(child);
      }
      return true;
    }
    const started = this.open.get(child);
    // Stop can win between workspace registration and the first start.
    // There is no public turn to settle in that case.
    if (!started && event.status === "interrupted") return false;
    if (!started || started.parentDelegationId !== owner || started.providerChildId !== event.providerChildId ||
        started.cloudTask !== event.cloudTask)
      throw new Error("Unregistered worker observation");
    return true;
  }

  acknowledge(event: ObservedDelegation) {
    const { delegationId, parentDelegationId, providerChildId, childTurnId, title, reportedModel } = event;
    this.open.set(delegationId, {
      delegationId, parentDelegationId, providerChildId, childTurnId, title, reportedModel,
      provider: "native", status: "interrupted",
      ...(event.cloudTask ? { cloudTask: "Private worker assignment" } : {}),
    });
  }

  settle(id: Id) {
    this.open.delete(id);
  }

  interrupted(owner?: Id) {
    return [...this.open.values()].reverse().filter(child =>
      !owner || owner === this.root || child.parentDelegationId === owner);
  }
}
