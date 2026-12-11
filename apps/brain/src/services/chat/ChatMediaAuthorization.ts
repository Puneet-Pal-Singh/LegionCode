import type { Env } from "../../types/ai";
import { withTranscriptRepository } from "../sessions/TranscriptPersistenceFactory";

/** Reuses authenticated transcript membership for durable chat media access. */
export async function ownsChatMediaSession(
  env: Env,
  userId: string,
  sessionId: string,
  expectedWorkspaceId?: string,
): Promise<boolean> {
  return await withTranscriptRepository(env, async (repository) => {
    const session = await repository.findSessionScope(userId, { sessionId, includeArchived: true });
    return session !== null && session.userId === userId && session.id === sessionId &&
      (expectedWorkspaceId === undefined || session.workspaceId === expectedWorkspaceId);
  });
}
