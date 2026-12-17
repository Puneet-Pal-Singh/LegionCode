import { ChevronDown, ChevronRight } from "lucide-react";
import {
  workflowPhaseLabel,
  type TurnWorkflowProjection,
} from "@legioncode/sdk";

interface WorkflowSummaryButtonProps {
  expanded: boolean;
  phase: TurnWorkflowProjection["phase"];
  title: string;
  collapsible: boolean;
  onToggle: () => void;
}

export function WorkflowSummaryButton({
  expanded,
  phase,
  title,
  collapsible,
  onToggle,
}: WorkflowSummaryButtonProps) {
  const content = (
    <>
      <span className="truncate">{title}</span>
      <span className="sr-only">{workflowPhaseLabel(phase)}</span>
    </>
  );

  if (!collapsible) {
    return (
      <div
        role="status"
        className="flex min-h-7 max-w-full items-center text-left text-sm leading-6 text-zinc-400"
      >
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className="flex min-h-7 max-w-full items-center gap-2 rounded-sm text-left text-sm leading-6 text-zinc-400 transition-colors hover:text-white focus-visible:text-white"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {content}
      {expanded ? (
        <ChevronDown
          aria-hidden="true"
          data-testid="workflow-summary-chevron-down"
          size={15}
          className="shrink-0"
        />
      ) : (
        <ChevronRight
          aria-hidden="true"
          data-testid="workflow-summary-chevron-right"
          size={15}
          className="shrink-0"
        />
      )}
    </button>
  );
}
