import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  workflowPhaseLabel,
  type TurnWorkflowProjection,
} from "@legioncode/sdk";

interface WorkflowSummaryButtonProps {
  expanded: boolean;
  projection: TurnWorkflowProjection;
  title: ReactNode;
  collapsible: boolean;
  onToggle: () => void;
}

export function WorkflowSummaryButton({
  expanded,
  projection,
  title,
  collapsible,
  onToggle,
}: WorkflowSummaryButtonProps) {
  const content = (
    <>
      <span className="truncate">{title}</span>
      <span className="sr-only">{workflowPhaseLabel(projection.phase, projection.items)}</span>
    </>
  );

  if (!collapsible) {
    return (
      <div
        role="status"
        className="flex w-full max-w-full items-center py-1 text-left text-[length:var(--lc-text-body)] text-zinc-400"
      >
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="group flex w-full max-w-full items-center gap-2 py-1 text-left text-[length:var(--lc-text-body)] text-zinc-400 transition-colors hover:text-zinc-200"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {content}
      {expanded ? (
        <ChevronDown
          aria-hidden="true"
          data-testid="workflow-summary-chevron-down"
          size={15}
          className="shrink-0 group-hover:text-zinc-200"
        />
      ) : (
        <ChevronRight
          aria-hidden="true"
          data-testid="workflow-summary-chevron-right"
          size={15}
          className="shrink-0 group-hover:text-zinc-200"
        />
      )}
    </button>
  );
}
