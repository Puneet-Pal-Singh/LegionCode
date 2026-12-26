import type { AgentSession } from "../types/session";
import { isSessionPersistenceReady } from "./session-persistence";

// A fragment selects an existing account session. It never carries access credentials.
export function privateChatLink(session: AgentSession) {
  if (session.archivedAt || !isSessionPersistenceReady(session.persistenceStatus)) return undefined;
  const url = new URL(window.location.pathname, window.location.origin);
  url.hash = new URLSearchParams({ chat: session.id }).toString();
  return url.href;
}
