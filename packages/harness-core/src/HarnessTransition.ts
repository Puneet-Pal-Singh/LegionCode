import type { HarnessNextSelection } from "@repo/platform-protocol";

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
  if (current.instanceId !== next.instanceId) return "handoff";
  // Configured instances cannot be rebound by a selection command.
  if (current.harness !== next.harness || current.connectionId !== next.connectionId)
    return "reject";
  return current.modelId === next.modelId ? "reuse" : "restart";
}
