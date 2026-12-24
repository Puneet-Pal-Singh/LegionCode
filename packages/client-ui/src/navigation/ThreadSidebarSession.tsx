import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ThreadSidebarDisplayStatus } from "@legioncode/sdk";
import { useDevicePreferences } from "../settings/devicePreferences.js";
import type { SidebarActivitySection } from "./useThreadSidebarActivity.js";

export type StatusFilter = ThreadSidebarDisplayStatus | "all";
type ActivityExpansion = Partial<Record<SidebarActivitySection, boolean>>;

export function useSidebarListState() {
  const initialRows = Number(useDevicePreferences().groupSize);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [isPinnedOpen, setIsPinnedOpen] = useState(true);
  const [isProjectsOpen, setIsProjectsOpen] = useState(true);
  const [isArchivedOpen, setIsArchivedOpen] = useState(false);
  const [collapsedChats, setCollapsedChats] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [activityExpansion, setActivityExpansion] = useState<ActivityExpansion>({});
  const [visibleCounts, setVisibleCounts] = useState<Readonly<Record<string, number>>>({});
  const scroll = useRef({ projects: 0, activity: 0 });
  useEffect(() => setVisibleCounts({}), [initialRows]);
  return {
    initialRows, visibleCounts, setVisibleCounts, scroll,
    statusFilter, setStatusFilter, isPinnedOpen, setIsPinnedOpen,
    isProjectsOpen, setIsProjectsOpen, isArchivedOpen, setIsArchivedOpen,
    collapsedChats, setCollapsedChats, collapsedWorkspaces, setCollapsedWorkspaces, collapsed, setCollapsed,
    activityExpansion, setActivityExpansion,
  };
}

const Session = createContext<ReturnType<typeof useSidebarListState> | null>(null);

// The Local and Cloud controllers mount separate views of one list. Keep only
// presentation state above them, never a controller, grant or transient dialog.
export function ThreadSidebarSession({ children }: { children: ReactNode }) {
  const state = useSidebarListState();
  return <Session.Provider value={state}>{children}</Session.Provider>;
}

export function useSidebarSession() {
  return useContext(Session);
}
