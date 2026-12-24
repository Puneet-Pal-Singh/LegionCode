import { useLayoutEffect } from "react";
import { useSubagentWorkspace } from "../conversation/workflow/SubagentWorkspace.js";

const tab = { id: "subagents", kind: "subagents", title: "Subagents" } as const;
export type SubagentTab = typeof tab;

export function useSubagentTab(open: (tool: SubagentTab) => void) {
  const request = useSubagentWorkspace()?.request;
  useLayoutEffect(() => {
    if (request) open(tab);
  }, [request, open]);
}
