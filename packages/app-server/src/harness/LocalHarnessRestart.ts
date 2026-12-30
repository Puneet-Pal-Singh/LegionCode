import { isDeepStrictEqual } from "node:util";
import { reviewTaskId } from "../review-child.js";
import { recoverDeviceChat } from "../device-chat.js";
import type { LocalPersistence } from "@repo/event-store/local";
import { usesHarnessBinding, type EventCursor, type TurnAdmission } from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";

export async function* localAdmissions(persistence: LocalPersistence) {
  let afterCursor: EventCursor | null = null;
  for (;;) {
    const page = await persistence.turnAdmissions.listForRecovery({ afterCursor, limit: 25 });
    if (!page.admissions.length) return;
    if (!page.nextCursor || page.nextCursor === afterCursor)
      throw new Error("Local harness admission recovery cursor did not advance");
    yield* page.admissions;
    afterCursor = page.nextCursor;
  }
}

// Review children consume a quoted patch and never acquire a checkout.
// Validate the canonical parent, destination and derived IDs before allowing
// lifecycle-only settlement. A claimed host always needs physical settlement.
export async function isUnboundReviewChild(persistence: LocalPersistence, admission: TurnAdmission) {
  const target = admission.run.harnessSelection?.selection;
  if (!target || admission.run.mode !== "plan" || admission.run.permissionProfileId !== "perm_localagentreview" ||
      !admission.clientRequestId.startsWith("review-") || admission.userMessage.type !== "user_message" ||
      typeof admission.userMessage.content.reviewSource !== "string") return false;
  const parent = await persistence.turnAdmissions.getByTurn(admission.userMessage.content.reviewSource);
  const targets = parent?.userMessage.type === "user_message" && parent.userMessage.content.reviewTargets;
  if (!parent || parent.run.userId !== admission.run.userId || parent.run.workspaceId !== admission.run.workspaceId ||
      parent.run.workerId !== admission.run.workerId || !Array.isArray(targets) ||
      !targets.some(entry => isDeepStrictEqual(entry, target)) ||
      !isDeepStrictEqual(admission.run.harnessSelection, { ...parent.run.harnessSelection, selection: target }))
    throw new Error("Review recovery does not match its parent admission");
  const task = persistence.reviewTasks.list(parent.run.threadId).find(t => t.child === admission.turn.id);
  const key = reviewTaskId(parent, target, task?.previous);
  if (task && (task.id !== key || task.childAttempt !== admission.runAttemptId ||
      task.parent !== parent.turn.id || task.attempt !== parent.runAttemptId))
    throw new Error("Review attempt changed");
  if (admission.clientRequestId !== "review-" + key || admission.run.threadId !== "thr_" + key)
    throw new Error("Review child identity changed");
  return !await persistence.harnessBindings.read({
    userId: admission.run.userId, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
  });
}

/** Reopen the existing admission/binding authorities without ever opening a
 * driver or resending a prompt. Unknown physical work retains its durable lease.
 */
export async function reconcileLocalHarnessRestart(persistence: LocalPersistence): Promise<void> {
  for await (const admission of localAdmissions(persistence)) {
    const target = admission.run.harnessSelection?.selection;
    if (!target || !usesHarnessBinding(target)) continue;
    const binding = await persistence.harnessBindings.read({
      userId: admission.run.userId, turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
    });
    if (binding) {
      // A claimed process may have survived the AppServer. The same writer
      // fences the exact claim; terminal replay is handled by that authority.
      // Absence of an attachment does not prove that open never happened.
      await persistence.harnessBindings.markRecoveryRequired({
        selection: binding.selection, claimId: admission.runAttemptId,
      });
      continue;
    }
    // An unbound, read-only patch child is recoverable without its provider.
    // Never classify a claimed host as a child based on a request prefix.
    if (await isUnboundReviewChild(persistence, admission)) {
      if (await recoverDeviceChat(admission, persistence.lifecycleEvents) === "unsupported")
        throw new Error("Cannot verify the review child history");
      continue;
    }
    const history = await persistence.lifecycleEvents.replay({
      turnId: admission.turn.id, afterSequence: null, limit: 1,
    });
    if (history.events.length > 0) continue;
    // A missing frozen claim plus zero lifecycle history proves this local
    // admission never reached host construction. Settle through the canonical
    // runtime append path; do not manufacture review artifacts or a retry.
    const lifecycle = new RuntimeLifecycleCoordinator({
      threadId: admission.run.threadId, workspaceId: admission.run.workspaceId,
      turnId: admission.turn.id, runAttemptId: admission.runAttemptId,
      producerId: admission.run.workerId, sink: persistence.lifecycleEvents,
      executionCapability: admission.run.executionCapability,
      clock: { now: () => new Date().toISOString() },
    });
    await lifecycle.start();
    await lifecycle.interrupt("Local App Server restarted before execution was claimed");
  }
}
