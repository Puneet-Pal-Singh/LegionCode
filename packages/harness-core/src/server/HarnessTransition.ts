import { compareHarnessBinding } from "../HarnessTransition.js";
import { HarnessSelectionSchema, type HarnessSelection } from "@repo/platform-protocol";
import type { HarnessStartCommand } from "@repo/worker-protocol";
import { HarnessHostError } from "./errors.js";

/** Starting another turn with an acknowledged native identity is distinct
 * from replaying the same attempt. Never downgrade a refused resume to start. */
export function assertCompatibleResume(
  command: HarnessStartCommand,
  predecessor: HarnessSelection,
  generation: string,
): void {
  const prior = HarnessSelectionSchema.parse(predecessor);
  const next = command.selection;
  const session = command.resumeSession;
  const binding = compareHarnessBinding(prior, next);
  const localCodex = next.harness === "codex" && next.policyId === "perm_localagentedit";
  const localReview = (next.harness === "claude" || next.harness === "opencode") && next.policyId === "perm_localagentreview";
  if (
    command.mode !== "start" || !session ||
    session.runAttemptId !== prior.runAttemptId ||
    session.instanceId !== prior.instanceId ||
    session.processGeneration === generation ||
    next.runAttemptId === prior.runAttemptId || next.turnId === prior.turnId ||
    (localCodex || localReview ? next.selectionRevision < prior.selectionRevision : next.selectionRevision !== prior.selectionRevision) ||
    next.userId !== prior.userId || next.workspaceId !== prior.workspaceId ||
    next.workspaceGrantId !== prior.workspaceGrantId || next.threadId !== prior.threadId ||
    next.environmentId !== prior.environmentId ||
    !(binding === "reuse" || (localCodex && binding === "restart")) ||
    next.authOwnerGeneration !== prior.authOwnerGeneration ||
    next.billingSource !== prior.billingSource ||
    next.policyId !== prior.policyId || next.policyRevision !== prior.policyRevision ||
    next.transport !== prior.transport || next.runtimeVersion !== prior.runtimeVersion ||
    next.protocolVersion !== prior.protocolVersion
  ) throw new HarnessHostError("stale_session");
}
