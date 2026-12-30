import { cn } from "../../classnames.js";
import { WORKFLOW_CADENCE, WORKFLOW_RAIL } from "./workflowPresentation.js";
import { FilePenLine, FileSearch, LoaderCircle, Terminal } from "lucide-react";
import type { Subagent } from "./SubagentWorkspace.js";

const operations = {
  list_files: "List directory", glob: "Find files", read_file: "Read file", grep: "Search files",
  request_shell: "Shell command", request_edit: "Edit request", request_verification: "Verification request",
};

export function CurrentOperation({ tool }: {
  tool: NonNullable<Subagent["report"]["inspections"]>[number]["tool"];
}) {
  const Icon = tool === "request_shell" || tool === "request_verification" ? Terminal : tool === "request_edit" ? FilePenLine : FileSearch;
  return <><Icon size={14} aria-hidden />{operations[tool]}</>;
}

export function WorkspaceActivity({ inspections }: Pick<Subagent["report"], "inspections">) {
  return (
    <>
      {Boolean(inspections?.length) && (
        <ol aria-label="Workspace activity" className={cn(WORKFLOW_RAIL, "mb-3 space-y-1 text-zinc-400")}>
          {inspections?.map(item => (
            <li key={item.id} className={cn(WORKFLOW_CADENCE, "flex items-center gap-2.5")}>
              {item.state === "running" && <LoaderCircle size={16} aria-hidden className="shrink-0 motion-safe:animate-spin" />}
              {"checkout" in item && item.checkout === "private"
                ? item.tool === "request_shell" ? "Private checkout command" : item.tool === "request_edit" ? "Private checkout edit" : "Private checkout verification"
                : operations[item.tool]}
              <span className="ml-auto capitalize">{item.state}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
