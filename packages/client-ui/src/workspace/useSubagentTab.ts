import { useLayoutEffect, useRef } from "react";
import { useSubagentTabRequest } from "../conversation/workflow/SubagentWorkspace.js";

export type SubagentTab = { id: "subagents"; kind: "subagents"; title: string };
const tab: SubagentTab = { id: "subagents", kind: "subagents", title: "Subagents" };

export function useSubagentTab(open: (tool: SubagentTab) => void, close: (id: string) => void) {
  const request = useSubagentTabRequest();
  const handled = useRef<typeof request | null>(null);
  useLayoutEffect(() => {
    const previous = handled.current;
    if (previous?.scope === request.scope && previous.request === request.request) return;
    handled.current = request;
    // A scope change resets the request. Drop only the old conversation's
    // inspector, preserving any unrelated files, terminals and browser tabs.
    if (request.request) open(tab);
    else if (previous?.request) close(tab.id);
  }, [request, open, close]);
}
