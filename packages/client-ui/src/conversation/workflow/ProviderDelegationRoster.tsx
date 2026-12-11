import type { WorkflowDelegation } from "@legioncode/sdk";
import { ChatMessage } from "../ChatMessage.js";
import { SubagentActivity } from "./SubagentActivity.js";
import type { Subagent } from "./SubagentWorkspace.js";

const outcomes = {
  working: "Working", completed: "Done", failed: "Failed",
  interrupted: "Stopped", unknown: "Status unavailable",
};

function titleFor(report: WorkflowDelegation) {
  const path = report.reportedAgentPath?.split("/").at(-1);
  return path ? path.replace(/_/g, " ").replace(/^./, (s) => s.toUpperCase()) : report.title;
}

export function providerAgents(reports: readonly WorkflowDelegation[]): Subagent[] {
  const titles = new Map<string, number>();
  return reports.map((report) => {
    const name = titleFor(report);
    const count = (titles.get(name) ?? 0) + 1;
    titles.set(name, count);
    return {
      id: report.delegationId,
      title: count === 1 ? name : name + " " + count,
      started: report.firstObservedAt,
      ended: report.status === "working" || report.status === "unknown" ? undefined : report.lastObservedAt,
      model: report.reportedModel,
      effort: report.reportedReasoningEffort,
      status: report.status,
      detail: <ProviderConversation report={report} />,
    };
  });
}

function ProviderConversation({ report }: { report: WorkflowDelegation }) {
  const provider = report.provider === "codex" ? "Codex" : "OpenCode";
  return (
    <section aria-label={provider + " conversation"} className="min-w-0 space-y-4">
      <p className="text-xs text-zinc-400" role="status">{provider} managed · {outcomes[report.status]}</p>
      {report.replies?.length ? report.replies.map((reply) => (
        <div key={reply.id}>
          <ChatMessage message={{ id: reply.id, role: "assistant", content: reply.text }} />
          {reply.truncated && <p className="text-xs text-zinc-400">Showing the first part of this reply.</p>}
        </div>
      )) : (
        <p className="text-sm text-zinc-400">
          {report.status === "working" ? "Waiting for a reply…" : provider + " didn’t return a reply for this subagent."}
        </p>
      )}
      <details className="text-xs text-zinc-400">
        <summary className="cursor-pointer py-1 hover:text-zinc-200">Run details</summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt>Model</dt><dd className="break-words">{report.reportedModel ?? "Not reported"}</dd>
          <dt>Reasoning</dt><dd>{report.reportedReasoningEffort ?? "Not reported"}</dd>
          <dt>First seen</dt><dd>{new Date(report.firstObservedAt).toLocaleString()}</dd>
          <dt>Last update</dt><dd>{new Date(report.lastObservedAt).toLocaleString()}</dd>
          <dt>Session</dt><dd className="break-all">{report.providerChildId}</dd>
        </dl>
      </details>
    </section>
  );
}

export function ProviderDelegationRoster({ delegations }: { delegations: readonly WorkflowDelegation[] }) {
  return <SubagentActivity agents={providerAgents(delegations)} />;
}
