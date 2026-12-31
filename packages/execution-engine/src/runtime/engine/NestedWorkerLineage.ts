import { ToolCallIdSchema, type DelegationId, type ObservedDelegation } from "@repo/platform-protocol";

// The same receipt format is verified by hosted interruption replay.
// The generation belongs to the immediate parent, including on hop two.
export function nestedCallId(owner: ObservedDelegation, generation: number | undefined,
    step: number, kind: "spawn" | "review") {
  if (!generation || !Number.isSafeInteger(generation) || generation < 1 ||
      owner.childTurnId !== owner.delegationId + "_" + generation ||
      !Number.isSafeInteger(step) || step < 0) throw new Error("Invalid worker launch generation");
  return ToolCallIdSchema.parse(`toolcall_${owner.childTurnId}_${step}_${kind}`);
}

export function nestedAncestry(ancestors: readonly DelegationId[], child: ObservedDelegation) {
  const parentDelegationId = ancestors.at(-1);
  if (!parentDelegationId || ancestors.length > 2 || new Set(ancestors).size !== ancestors.length ||
      ancestors.includes(child.delegationId) || (child.parentDelegationId && child.parentDelegationId !== parentDelegationId))
    throw new Error("Invalid nested worker ancestry");
  return {
    parentDelegationId, reportedAgentNickname: child.title,
    reportedAgentPath: "/root/" + [...ancestors, child.delegationId].map(id => id.replace(/-/gu, "_")).join("/"),
  };
}

// Use the session's acknowledged starts. No second admission or event store.
// Call before changing the open set, including on a terminal observation.
export function assertNestedObservation(open: ReadonlyMap<string, ObservedDelegation>,
    direct: DelegationId, generation: number, event: ObservedDelegation) {
  const root = open.get(direct);
  const parent = event.parentDelegationId && open.get(event.parentDelegationId);
  const prior = open.get(event.delegationId);
  if (!root?.cloudTask || root.parentDelegationId || root.childTurnId !== direct + "_" + generation ||
      !parent || !parent.cloudTask || !parent.childTurnId || (parent !== root && parent.parentDelegationId !== direct) ||
      event.provider !== "native" || event.delegationId === direct || event.delegationId === parent.delegationId ||
      event.childTurnId !== event.delegationId + "_1") throw new Error("Invalid nested worker owner");
  const prefix = (event.cloudTask ? "nested:" + parent.delegationId + ":" : "") +
    "toolcall_" + parent.childTurnId + "_";
  const suffix = event.cloudTask ? "_spawn:1" : "_review:1";
  if (!event.providerChildId.startsWith(prefix) || !event.providerChildId.endsWith(suffix) ||
      !/^(?:0|[1-9][0-9]*)$/u.test(event.providerChildId.slice(prefix.length, -suffix.length)))
    throw new Error("Invalid nested worker receipt");
  if (event.childTurnStarted ? prior || event.status !== "working" :
      !prior || prior.parentDelegationId !== event.parentDelegationId || prior.providerChildId !== event.providerChildId ||
      prior.childTurnId !== event.childTurnId || !!prior.cloudTask !== !!event.cloudTask)
    throw new Error("Stale nested worker observation");
  if (event.status !== "working" && [...open.values()].some(item => item.parentDelegationId === event.delegationId))
    throw new Error("Nested worker has unsettled descendants");
}
