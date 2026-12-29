import type { HarnessAdmissionSelection, HarnessNextSelection } from "@repo/platform-protocol";

type Target = HarnessNextSelection | null;

/** Selection changes only the next writer. Reuse here means the same configuration,
 * never authority to reuse a process, conversation history or native session. */
export function decideHarnessTransition(
  current: Target,
  next: Target,
  placement: "local" | "hosted",
): "reuse" | "restart" | "handoff" | "reject" {
  if (placement === "local" && next?.harness === "antigravity") return "reject";
  if (!current || !next) return current === next ? "reuse" : "handoff";
  return compareHarnessBinding(current, next);
}

export function compareHarnessBinding(current: HarnessNextSelection, next: HarnessNextSelection) {
  if (current.instanceId !== next.instanceId) return "handoff";
  // Configured instances cannot be rebound by a selection command.
  if (current.harness !== next.harness || current.connectionId !== next.connectionId)
    return "reject";
  return current.modelId === next.modelId ? "reuse" : "restart";
}

type Writer = {
  harnessSelection?: HarnessAdmissionSelection | null;
  account?: { connectionId: string; ownerGeneration: number } | null;
  providerId?: string | null;
  modelId?: string | null;
};

/** Queue entries and interrupted turns are already addressed. Only a reviewed
 * new prompt may move their contents to a different writer. */
export function planHarnessTransition(
  current: Writer,
  next: Writer,
  placement: "local" | "hosted",
  purpose: "prompt" | "steer" | "resume",
) {
  const prior = current.harnessSelection;
  const capture = next.harnessSelection;
  let decision = decideHarnessTransition(prior?.selection ?? null, capture?.selection ?? null, placement);
  if (prior && capture && prior.environmentId !== capture.environmentId) return "reject";
  if (!prior?.selection && !capture?.selection) {
    if ((current.providerId ?? null) !== (next.providerId ?? null) ||
        current.account?.connectionId !== next.account?.connectionId ||
        current.account?.ownerGeneration !== next.account?.ownerGeneration) decision = "handoff";
    else if ((current.modelId ?? null) !== (next.modelId ?? null)) decision = "restart";
  }
  if (purpose !== "prompt" && (decision !== "reuse" ||
      (capture && capture.selectionRevision !== (prior?.selectionRevision ?? 0)))) return "reject";
  return decision;
}
