import type { TurnWorkflowProjection, WorkflowItem } from "@legioncode/sdk";
import { ChevronRight } from "lucide-react";
import { formatCost, formatTokenCount } from "../context/context-format.js";

type Request = NonNullable<WorkflowItem["request"]>;

// Count the union of closed intervals. An incomplete replay cannot establish
// a total, and overlapping questions must not double charge elapsed time.
function requestWait(requests: Request[]): string | null {
  if (!requests.length) return null;
  const ranges: [number, number][] = [];
  for (const request of requests) {
    if (!request.requestedAt || !request.settledAt) return null;
    const start = Date.parse(request.requestedAt);
    const end = Date.parse(request.settledAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    ranges.push([start, end]);
  }
  let total = 0;
  let through = -Infinity;
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, end - Math.max(start, through));
    through = Math.max(through, end);
  }
  if (total < 1000) return `${total} ms`;
  const seconds = Math.round(total / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function Metric({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (value == null) return null;
  return (
    <div className="min-w-0">
      <dt className="text-zinc-400">{label}</dt>
      <dd className="tabular-nums text-zinc-200 [overflow-wrap:anywhere]">
        {typeof value === "number" ? formatTokenCount(value) : value}
      </dd>
    </div>
  );
}

export function TurnDetails({ projection }: { projection: TurnWorkflowProjection }) {
  const { usage, items } = projection;
  const approvals: Request[] = [];
  const questions: Request[] = [];
  let calls = 0;
  for (const item of items) {
    if (item.kind === "tool_call") calls++;
    if (item.kind === "approval_request" && item.request) approvals.push(item.request);
    if (item.kind === "user_input_request" && item.request) questions.push(item.request);
  }
  if (!usage && !calls && !approvals.length && !questions.length) return null;
  const estimate = usage?.measurementSource === "estimate";
  const cost = usage?.cumulativeThreadCost ?? usage?.currentTurnCost;
  const currency = usage?.currency;
  const formattedCost = cost != null && currency && /^[A-Z]{3}$/u.test(currency)
    ? cost > 0 && cost < 0.0001 ? `<${formatCost(0.0001, currency)}` : formatCost(cost, currency)
    : null;
  return (
    <details className="group/details my-1 text-sm">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1 text-zinc-400 hover:text-zinc-200 focus-visible:outline focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} aria-hidden="true" className="group-open/details:rotate-90" />
        Turn details
      </summary>
      <dl className="ml-1.5 mt-2 grid grid-cols-2 gap-3 border-l border-zinc-800 pl-4 sm:grid-cols-3">
        <Metric label="Tool calls" value={calls} />
        <Metric label="Approval requests" value={approvals.length} />
        <Metric label="Awaiting approval" value={requestWait(approvals)} />
        <Metric label="Awaiting input" value={requestWait(questions)} />
        {usage && <>
          <Metric label="Provider" value={usage.providerId} />
          <Metric label="Model" value={usage.modelId} />
          <Metric label={estimate && usage.reportedSide !== "input" ? "Estimated input tokens" : "Input tokens"} value={usage.inputTokens} />
          <Metric label={estimate && usage.reportedSide !== "output" ? "Estimated output tokens" : "Output tokens"} value={usage.outputTokens} />
          <Metric label="Reasoning tokens" value={usage.reasoningTokens} />
          <Metric label="Cached input tokens" value={usage.cachedInputTokens} />
          <Metric label="Cumulative tokens" value={usage.cumulativeThreadTokens} />
          <Metric label={usage.cumulativeThreadCost == null ? "Latest cost" : "Cumulative cost"} value={formattedCost} />
        </>}
      </dl>
      {usage && <p className="ml-6 mt-2 text-xs text-zinc-400">
        Latest usage snapshot. Cumulative figures cover recorded work only.
        {formattedCost && " Cost is an estimate."}
      </p>}
    </details>
  );
}
