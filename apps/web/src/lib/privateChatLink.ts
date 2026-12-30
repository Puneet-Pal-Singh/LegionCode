import type { AgentSession } from "../types/session";
import { isSessionPersistenceReady } from "./session-persistence";

// Copy only the stable hosted session ID, without unrelated query or fragment data.
export function privateChatLink(session: AgentSession) {
  if (session.archivedAt || !isSessionPersistenceReady(session.persistenceStatus)) return undefined;
  const url = new URL("/agents", window.location.origin);
  url.searchParams.set("cloudThread", session.id);
  return url.href;
}
