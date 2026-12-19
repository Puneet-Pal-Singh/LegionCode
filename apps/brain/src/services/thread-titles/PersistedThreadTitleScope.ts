import type { Env } from "../../types/ai";
import { withTranscriptRepository } from "../sessions/TranscriptPersistenceFactory";

export interface PersistedThreadTitleScope {
  threadId: string;
  runId: string;
  workspaceId: string;
  firstMessageId: string;
}

/** Resolves only server-persisted identity required for a title mutation. */
export async function readPersistedThreadTitleScope(
  env: Env,
  userId: string,
  sessionId: string,
): Promise<PersistedThreadTitleScope | null> {
  return await withTranscriptRepository(env, async (repository) => {
    // Terminal turns clear activeRunId. The owned session projection also
    // includes the admitted run for the current turn after it finishes.
    const { sessions } = await repository.listSessions(userId, sessionId);
    const session = sessions.find((item) => item.id === sessionId && item.userId === userId);
    const runId = session?.activeRunId ?? session?.latestRunId;
    if (
      !session?.threadId ||
      !runId ||
      !session.workspaceId
    ) {
      return null;
    }

    let cursor: number | null = 0;
    while (cursor !== null) {
      const page = await repository.listTranscript({
        sessionId,
        userId,
        cursor,
        limit: 100,
      });
      const firstUserMessage = page.messages.find(
        (message) => message.role === "user",
      );
      if (firstUserMessage) {
        return {
          threadId: session.threadId,
          runId,
          workspaceId: session.workspaceId,
          firstMessageId: firstUserMessage.id,
        };
      }
      cursor = page.nextCursor;
    }

    return null;
  });
}
