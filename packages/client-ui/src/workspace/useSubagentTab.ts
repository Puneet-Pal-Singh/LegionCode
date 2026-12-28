import { useLayoutEffect } from "react";
import { useSubagentWorkspace } from "../conversation/workflow/SubagentWorkspace.js";

export type SubagentTab = { id: "subagents"; kind: "subagents"; title: string };
const tab: SubagentTab = { id: "subagents", kind: "subagents", title: "Subagents" };

export function useSubagentTab(open: (tool: SubagentTab) => void) {
  const request = useSubagentWorkspace()?.request;
  useLayoutEffect(() => {
    if (request) open(tab);
  }, [request, open]);
}
