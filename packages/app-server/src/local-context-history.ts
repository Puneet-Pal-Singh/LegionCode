import { planHarnessTransition } from "@repo/harness-core/client";
import type { RuntimeCredentialReference } from "@repo/shared-types";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  LocalTurnConfigurationSchema, type EventCursor, type Thread, type TurnAdmission,
} from "@repo/platform-protocol";

export function contextAction(admission: TurnAdmission) {
  const user = admission.userMessage;
  if (user.type !== "user_message" || user.content.harnessSelection) return;
  const config = LocalTurnConfigurationSchema.safeParse(user.content.configuration);
  return config.success ? config.data.contextAction : undefined;
}

// Resolve the last clear before looking up any image, queued input or lifecycle
// event. The visible transcript continues to use the full admission history.
export async function contextAdmissions(
  store: LocalPersistence["turnAdmissions"],
  thread: Pick<Thread, "id" | "workspaceId">,
  assertActive: () => void,
  current?: TurnAdmission,
  pendingAccount?: RuntimeCredentialReference,
) {
  const history: TurnAdmission[] = [];
  const accountOf = ({ run, turn, runAttemptId }: TurnAdmission) => store.readCredentialAcquisition({
    userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
    runId: run.id, turnId: turn.id, runAttemptId,
  });
  const account = current ? await accountOf(current) : pendingAccount;
  const writer = { ...current?.run, providerId: account?.providerId ?? current?.run.providerId, account };
  let afterCursor: EventCursor | null = null;
  do {
    assertActive();
    const page = await store.listByThread({ threadId: thread.id, afterCursor, limit: 100 });
    for (const saved of page.admissions) {
      if (saved.run.threadId !== thread.id || saved.run.workspaceId !== thread.workspaceId)
        throw new Error("Native history crosses a conversation boundary");
      const admission = current && saved.turn.id === current.turn.id ? current : saved;
      // Selecting Native does not authorize exporting delegated turns. Keep the
      // visible transcript intact, but start provider context after that writer.
      if (admission.run.harnessSelection?.selection ||
          (admission.userMessage.type === "user_message" && admission.userMessage.content.harnessSelection !== undefined)) {
        history.length = 0;
        continue;
      }
      if (contextAction(admission) === "clear") history.length = 0;
      const transition = admission === current ? "reuse" : planHarnessTransition(
        { ...admission.run, account: await accountOf(admission) }, writer, "local", "prompt",
      );
      if (transition === "handoff" || transition === "reject") {
        history.length = 0;
        continue;
      }
      history.push(admission);
      if (admission === current) return history;
    }
    afterCursor = page.nextCursor;
  } while (afterCursor !== null);
  if (current) throw new Error("Native admission is missing from canonical conversation history");
  return history;
}
