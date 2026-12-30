import { recoverDeviceChat } from "../device-chat.js";
import type { LocalPersistence } from "@repo/event-store/local";
import { usesHarnessBinding, type EventCursor } from "@repo/platform-protocol";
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

/** Reopen the existing admission/binding authorities without ever opening a
 * driver or resending a prompt. Unknown physical work retains its durable lease.
 */
export async function reconcileLocalHarnessRestart(persistence: LocalPersistence): Promise<void> {
  for await (const admission of localAdmissions(persistence)) {
    if (!usesHarnessBinding(admission.run.harnessSelection?.selection)) continue;
    if (admission.run.mode === "plan" && admission.clientRequestId.startsWith("review-") &&
        admission.userMessage.type === "user_message" && admission.userMessage.content.reviewSource) {
      // Patch reviewers have no reusable process binding or checkout lease.
      await recoverDeviceChat(admission, persistence.lifecycleEvents);
      continue;
    }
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
