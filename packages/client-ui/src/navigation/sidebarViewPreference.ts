import { useSyncExternalStore } from "react";

export type SidebarView = "projects" | "activity";

const VIEW_KEY = "legioncode:sidebar-view";
const VIEW_CHANGE = "legioncode:sidebar-view-changed";
let viewPreference: SidebarView = "projects";

function readView(): SidebarView {
  try {
    const stored = window.localStorage.getItem(VIEW_KEY);
    if (stored === "activity" || stored === "projects") return stored;
  } catch {
    // The view can still change while browser storage is unavailable.
  }
  return viewPreference;
}

export function setSidebarView(view: SidebarView): void {
  viewPreference = view;
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Keep the preference for this window.
  }
  window.dispatchEvent(new Event(VIEW_CHANGE));
}

function subscribeView(onChange: () => void): () => void {
  window.addEventListener(VIEW_CHANGE, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(VIEW_CHANGE, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useSidebarView(): SidebarView {
  return useSyncExternalStore(subscribeView, readView, () => "projects");
}
