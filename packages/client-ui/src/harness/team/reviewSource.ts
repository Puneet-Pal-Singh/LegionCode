import type { ConversationScope } from "@legioncode/sdk";
import { HarnessTeamCommandSchema } from "@repo/platform-protocol";
import type { TeamRequest } from "./TeamSession.js";

export { containsTeamCredential as containsCredential } from "@repo/platform-protocol";

/** Send the acknowledged identity and approved history only. The hosted
 * reader resolves immutable evidence independently of the active chat view. */
export function scheduledReview(request: TeamRequest, turn: ConversationScope) {
  const parsed = HarnessTeamCommandSchema.safeParse({
    ...request,
    sourceTurnId: turn.turnId,
    sourceAttempt: { threadId: turn.threadId, runAttemptId: turn.runAttemptId },
  });
  return parsed.success && parsed.data.type === "start" ? parsed.data : undefined;
}
