import { preferenceStore } from "../settings/preferenceStore.js";

export type SidebarView = "projects" | "activity";

const sidebarView = preferenceStore<SidebarView>(
  "legioncode:sidebar-view",
  "projects",
  (raw) => raw === "activity" ? "activity" : "projects",
  (view) => view,
);

export const setSidebarView = sidebarView.write;
export const useSidebarView = sidebarView.useValue;
export const resetSidebarView = sidebarView.reset;
