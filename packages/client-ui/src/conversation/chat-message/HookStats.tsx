import { buildHookStats, type HookInvocationAuditEvent, type HookStatsReadModel } from "@legioncode/sdk";
import { Activity, Ban, CheckCircle2, ChevronRight, CircleAlert, Clock3 } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { HookDialog } from "../../HookDialog.js";
import { cn } from "../../classnames.js";

type HistoryEntry = HookStatsReadModel["history"][number];

export function HookAuditAction({ audits }: { audits: readonly HookInvocationAuditEvent[] }) {
  const [open, setOpen] = useState(false);
  const stats = useMemo(() => buildHookStats({ events: audits }), [audits]);
  return (
    <>
      <button
        type="button"
        className={cn(
          "inline-flex items-center gap-1.5 rounded p-1 text-xs transition hover:bg-zinc-800 hover:text-zinc-200",
          stats.failed || stats.blocked ? "text-amber-400" : "text-zinc-500",
        )}
        aria-haspopup="dialog"
        aria-label="View hook stats"
        onClick={() => setOpen(true)}
      >
        <Activity size={14} aria-hidden="true" />
        Hook activity
      </button>
      {open && createPortal(
        <HookStatsDialog stats={stats} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}

function HookStatsDialog({ stats, onClose }: { stats: HookStatsReadModel; onClose(): void }) {
  return (
    <HookDialog title="Hook activity" subtitle="This turn" icon={Activity} onClose={onClose}>
      <dl className="ui-surface-section grid grid-cols-3 divide-x divide-zinc-800 py-3">
        <Metric label="Runs" value={stats.runs} />
        <Metric label="Blocked" value={stats.blocked} tone="text-amber-300" />
        <Metric label="Failed" value={stats.failed} tone="text-red-300" />
      </dl>
      <h3 className="mb-2 mt-5 font-medium">Run history</h3>
      <div className="divide-y divide-zinc-800/70">
        {stats.history.map(entry => (
          <RunDetails key={entry.audit.invocation.invocationId} entry={entry} />
        ))}
      </div>
    </HookDialog>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="px-4">
      <dt className="text-sm text-zinc-400">{label}</dt>
      <dd className={cn("mt-1 text-xl font-semibold tabular-nums", value > 0 && tone)}>{value}</dd>
    </div>
  );
}

function RunDetails({ entry }: { entry: HistoryEntry }) {
  const { invocation, metadata } = entry.audit;
  const failed = entry.status === "failed" || entry.status === "timed_out";
  const Icon = failed ? CircleAlert : entry.status === "blocked" ? Ban : entry.status === "completed" ? CheckCircle2 : Clock3;
  return (
    <details className="group/run">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-2 py-2.5 text-sm text-zinc-400 hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span title={label(entry.status)} className={cn(
          "shrink-0",
          failed && "text-red-300",
          entry.status === "blocked" && "text-amber-300",
          entry.status === "completed" && "text-emerald-400",
        )}>
          <Icon size={15} aria-hidden="true" />
          <span className="sr-only">{label(entry.status)}</span>
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
          <span className="break-all font-medium text-zinc-100">{invocation.eventName}</span>
          <span>{label(invocation.source)}</span>
        </span>
        <span className="shrink-0 tabular-nums">
          {metadata.durationMs === null ? label(entry.status) : metadata.durationMs.toLocaleString() + " ms"}
        </span>
        <ChevronRight size={15} aria-hidden="true" className="shrink-0 group-open/run:rotate-90" />
      </summary>
      <dl className="mb-3 ml-9 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 py-1 text-sm text-zinc-300 [overflow-wrap:anywhere] [&>dt]:text-zinc-400">
        <dt>Status</dt><dd>{label(entry.status)}</dd>
        <dt>Handler</dt><dd>{invocation.displayName ?? invocation.handlerId}</dd>
        {invocation.toolName && <><dt>Tool</dt><dd><code>{invocation.toolName}</code></dd></>}
        {invocation.observedStatus && <><dt>Observed result</dt><dd>{label(invocation.observedStatus)}</dd></>}
        <dt>Started</dt><dd><time dateTime={invocation.startedAt}>{new Date(invocation.startedAt).toLocaleString()}</time></dd>
        {invocation.errorMessage && <><dt>Error</dt><dd className="text-red-300">{invocation.errorMessage}</dd></>}
      </dl>
    </details>
  );
}

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}
