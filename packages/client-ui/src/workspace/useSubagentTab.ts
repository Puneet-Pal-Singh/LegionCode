import { useLayoutEffect, useRef } from "react";
import { useSubagentWorkspace } from "../conversation/workflow/SubagentWorkspace.js";

export type SubagentTab = { id: "subagents"; kind: "subagents"; title: string };
const tab: SubagentTab = { id: "subagents", kind: "subagents", title: "Subagents" };

export function useSubagentTab(open: (tool: SubagentTab) => void, close: (id: string) => void) {
  const request = useSubagentWorkspace()?.request;
  const handled = useRef(0);
  useLayoutEffect(() => {
    const next = request ?? 0;
    if (next === handled.current) return;
    handled.current = next;
    // A scope change resets the request. Drop only the old conversation's
    // inspector, preserving any unrelated files, terminals and browser tabs.
    if (next) open(tab);
    else close(tab.id);
  }, [request, open, close]);
}
