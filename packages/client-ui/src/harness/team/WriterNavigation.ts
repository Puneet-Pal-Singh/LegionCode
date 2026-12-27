import { createContext, useContext } from "react";
import type { HostedSession } from "@legioncode/sdk";
import type { TeamSession } from "./TeamSession.js";

export type WriterRow = Pick<HostedSession, "id" | "writer" | "repository" | "activeRunId" |
  "status" | "archivedAt" | "lastTerminalTurn" | "waitingForInputTurnId"> & {
    workspaceId?: string | null;
    title?: string;
    name?: string;
  };

export interface WriterNavigation {
  /** Undefined uses workspace selection. Null means session selection is loading. */
  branch?: string | null;
  sessions: readonly WriterRow[];
  open: (id: string) => void;
  refresh: () => Promise<void>;
}

export const WriterHost = createContext<WriterNavigation | null>(null);

// Web and Desktop already refresh the authenticated sidebar projection.
// Keep its account boundary and navigation guards when opening a child.
export function useWriterNavigation(team: TeamSession) {
  const navigation = useContext(WriterHost);
  if (!navigation) return null;
  const { workspaceId, sessionId } = team.owner;
  const current = navigation.sessions.find(row => row.id === sessionId);
  if (!current?.repository || current.archivedAt || current.workspaceId !== workspaceId) return null;
  const matches = (row: WriterRow) => !row.archivedAt && row.workspaceId === workspaceId &&
    row.repository?.toLowerCase() === current.repository?.toLowerCase();
  const parent = current.writer && navigation.sessions.find(row =>
    row.id === current.writer?.parentSessionId && matches(row));
  const children = navigation.sessions.filter(row => row.writer?.parentSessionId === current.id && matches(row));
  return { current, parent, children, branch: navigation.branch, open: navigation.open, refresh: navigation.refresh };
}
