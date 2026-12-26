import { useDevicePreferences, updateDevicePreferences } from "../settings/devicePreferences.js";
import { useState } from "react";

export type DiffLayout = "stacked" | "split";

export function useChangesPanelViewState() {
  const { diffLayout, diffWrap: wordWrap } = useDevicePreferences();
  const setDiffLayout = (layout: DiffLayout) => updateDevicePreferences({ diffLayout: layout });
  const setWordWrap = (enabled: boolean) => updateDevicePreferences({ diffWrap: enabled });
  const [allDiffsCollapsed, setAllDiffsCollapsed] = useState(false);
  const toggleAllDiffs = (): void =>
    setAllDiffsCollapsed((current) => !current);

  return {
    diffLayout,
    setDiffLayout,
    wordWrap,
    setWordWrap,
    allDiffsCollapsed,
    toggleAllDiffs,
  };
}
