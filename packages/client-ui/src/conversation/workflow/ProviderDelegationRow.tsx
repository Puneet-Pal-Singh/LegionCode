import type { WorkflowDelegation } from "@legioncode/sdk";

const STATUS_LABELS: Record<WorkflowDelegation["status"], string> = {
  working: "Working",
  completed: "Done",
  failed: "Failed",
  interrupted: "Interrupted",
  unknown: "Not reported",
};

const PROVIDER_LABELS: Record<WorkflowDelegation["provider"], string> = {
  codex: "Codex",
  opencode: "OpenCode",
};

export function ProviderDelegationRow({ delegation }: { delegation: WorkflowDelegation }) {
  return (
    <details className="min-w-0 text-sm" data-delegation-id={delegation.delegationId}>
      <summary className="cursor-pointer break-words rounded-sm py-1 text-zinc-200 focus-visible:outline focus-visible:outline-2">
        <span className="font-medium">{delegation.title}</span>
        <span className="ml-2 text-zinc-400">Provider managed</span>
        <span className="ml-2 text-zinc-400" role="status">
          <span className="sr-only">Last reported status </span>
          {STATUS_LABELS[delegation.status]}
        </span>
      </summary>
      <div className="space-y-2 py-2 pl-4 text-zinc-400">
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          <div>
            <dt className="inline">Provider </dt>
            <dd className="inline text-zinc-200">{PROVIDER_LABELS[delegation.provider]}</dd>
          </div>
          <div className="min-w-0 break-words">
            <dt className="inline">Provider child ID </dt>
            <dd className="inline text-zinc-200">{delegation.providerChildId}</dd>
          </div>
          <div className="min-w-0 break-words">
            <dt className="inline">Model </dt>
            <dd className="inline text-zinc-200">{delegation.reportedModel ?? "Not reported"}</dd>
          </div>
        </dl>
        <p>Child transcript unavailable.</p>
      </div>
    </details>
  );
}
