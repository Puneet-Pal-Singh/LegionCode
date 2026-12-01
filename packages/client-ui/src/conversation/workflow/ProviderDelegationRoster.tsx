import type { WorkflowDelegation } from "@legioncode/sdk";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "../../classnames.js";

const STATUS: Record<WorkflowDelegation["status"], { label: string; color: string }> = {
  working: { label: "Working", color: "bg-emerald-400" },
  completed: { label: "Done", color: "bg-zinc-400" },
  failed: { label: "Failed", color: "bg-red-400" },
  interrupted: { label: "Interrupted", color: "bg-amber-400" },
  unknown: { label: "Not reported", color: "bg-zinc-500" },
};

const PROVIDER_LABELS: Record<WorkflowDelegation["provider"], string> = {
  codex: "Codex",
  opencode: "OpenCode",
};

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function childTitle(delegation: WorkflowDelegation) {
  return delegation.reportedAgentPath?.slice("/root/".length) ?? delegation.title;
}

export function ProviderDelegationRoster({
  delegations,
}: {
  delegations: readonly WorkflowDelegation[];
}) {
  const [selectedId, setSelectedId] = useState<WorkflowDelegation["delegationId"] | null>(null);
  const selected = delegations.find(({ delegationId }) => delegationId === selectedId);
  const inspectorId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const titleCounts = new Map<string, number>();
  for (const delegation of delegations) {
    const title = childTitle(delegation);
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }

  useEffect(() => {
    if (selectedId) headingRef.current?.focus();
  }, [selectedId]);

  const closeInspector = () => {
    setSelectedId(null);
    openerRef.current?.focus();
  };

  return (
    <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2 pl-6">
      <ul aria-label="Provider subagents" className="min-w-0 space-y-1">
        {delegations.map((delegation) => {
          const status = STATUS[delegation.status];
          const isSelected = selectedId === delegation.delegationId;
          const title = childTitle(delegation);
          return (
            <li key={delegation.delegationId} data-delegation-id={delegation.delegationId}>
              <button
                type="button"
                aria-expanded={isSelected}
                aria-controls={isSelected ? inspectorId : undefined}
                className={cn(
                  "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-zinc-200 hover:bg-zinc-800/60 focus-visible:outline focus-visible:outline-2",
                  isSelected && "bg-zinc-800/60",
                )}
                onClick={(event) => {
                  openerRef.current = event.currentTarget;
                  if (isSelected) closeInspector();
                  else setSelectedId(delegation.delegationId);
                }}
              >
                <span className={cn("size-2 shrink-0 rounded-full", status.color)} aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">
                  {title}
                  {(titleCounts.get(title) ?? 0) > 1 ? (
                    <span className="ml-2 font-mono text-xs text-zinc-400">
                      <span className="sr-only">Provider child ID ending in </span>
                      {delegation.providerChildId.slice(-8)}
                    </span>
                  ) : null}
                </span>
                <span className="text-xs text-zinc-400" role="status">
                  <span className="sr-only">Last reported status </span>
                  {status.label}
                </span>
                <ChevronRight className="size-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {selected ? (
        <section
          id={inspectorId}
          aria-labelledby={`${inspectorId}-title`}
          className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeInspector();
          }}
        >
          <button
            type="button"
            onClick={closeInspector}
            className="mb-2 inline-flex min-h-7 items-center gap-1.5 rounded text-xs text-zinc-400 hover:text-zinc-100 focus-visible:outline focus-visible:outline-2"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Back to subagents
          </button>
          <h3
            id={`${inspectorId}-title`}
            ref={headingRef}
            tabIndex={-1}
            className="break-words font-medium text-zinc-100 outline-none"
          >
            {childTitle(selected)}
          </h3>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-zinc-400">
            <dt>Provider</dt>
            <dd className="text-zinc-200">{PROVIDER_LABELS[selected.provider]}</dd>
            <dt>Model</dt>
            <dd className="break-words text-zinc-200">{selected.reportedModel ?? "Not reported"}</dd>
            <dt>Reasoning effort</dt>
            <dd className="break-words text-zinc-200">{selected.reportedReasoningEffort ?? "Not reported"}</dd>
            <dt>First reported</dt>
            <dd className="text-zinc-200">
              <time dateTime={selected.firstObservedAt}>{dateTime.format(new Date(selected.firstObservedAt))}</time>
            </dd>
            <dt>Last reported</dt>
            <dd className="text-zinc-200">
              <time dateTime={selected.lastObservedAt}>{dateTime.format(new Date(selected.lastObservedAt))}</time>
            </dd>
            <dt>Provider child ID</dt>
            <dd className="break-all font-mono text-zinc-200">{selected.providerChildId}</dd>
          </dl>
          <p className="mt-3 text-xs text-zinc-400">The provider manages this subagent. Its transcript is unavailable.</p>
        </section>
      ) : null}
    </div>
  );
}
