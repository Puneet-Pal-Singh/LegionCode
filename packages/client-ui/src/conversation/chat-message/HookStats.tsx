import { buildHookStats, type HookInvocationAuditEvent, type HookStatsReadModel } from "@legioncode/sdk";
import { Anchor, ChevronRight, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
        <Anchor size={14} aria-hidden="true" />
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
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      onClose={event => { if (!event.currentTarget.open) onClose(); }}
      onClick={event => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="fixed inset-0 m-auto w-[min(680px,calc(100vw-2rem))] overflow-hidden rounded-[22px] border border-white/10 bg-[#212121] p-0 text-left text-zinc-100 shadow-2xl backdrop:bg-black/65"
    >
      <div className="flex h-[min(520px,calc(100dvh-2rem))] flex-col text-[1.125rem]">
        <header className="flex shrink-0 items-center justify-between gap-4 px-5 pt-5 sm:px-8 sm:pt-7">
          <h2 id={title} className="text-[1.45rem] font-semibold tracking-tight">Hook stats</h2>
          <button
            type="button"
            aria-label="Close hook stats"
            onClick={() => dialog.current?.close()}
            className="-mr-2 rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-zinc-300"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6 pt-5 [scrollbar-gutter:stable] sm:px-8">
          <dl className="grid grid-cols-[1fr_auto] gap-y-3 text-zinc-300">
            <dt>Runs</dt><dd className="text-right tabular-nums text-zinc-100">{stats.runs}</dd>
            <dt>Blocked</dt><dd className="text-right tabular-nums text-zinc-100">{stats.blocked}</dd>
            <dt>Failed</dt><dd className="text-right tabular-nums text-zinc-100">{stats.failed}</dd>
          </dl>
          <h3 className="mb-2 mt-8 font-medium">Run history</h3>
          {stats.history.map(entry => (
            <RunDetails key={entry.audit.invocation.invocationId} entry={entry} />
          ))}
        </div>
      </div>
    </dialog>
  );
}

function RunDetails({ entry }: { entry: HistoryEntry }) {
  const { invocation, metadata } = entry.audit;
  return (
    <details className="group/run">
      <summary className="-mx-2 flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-2 text-zinc-400 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-zinc-400 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={15} aria-hidden="true" className="shrink-0 group-open/run:rotate-90" />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <span className={cn(
            (entry.status === "failed" || entry.status === "timed_out") && "text-red-300",
            entry.status === "blocked" && "text-amber-300",
          )}>{label(entry.status)}</span>
          <span className="break-all font-medium text-zinc-100">{invocation.eventName}</span>
          <span>{label(invocation.source)}</span>
        </span>
      </summary>
      <dl className="ml-6 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 py-2 text-base text-zinc-300 [overflow-wrap:anywhere] [&>dt]:text-zinc-400">
        <dt>Handler</dt><dd>{invocation.displayName ?? invocation.handlerId}</dd>
        {invocation.toolName && <><dt>Tool</dt><dd><code>{invocation.toolName}</code></dd></>}
        {invocation.observedStatus && <><dt>Observed result</dt><dd>{label(invocation.observedStatus)}</dd></>}
        <dt>Started</dt><dd><time dateTime={invocation.startedAt}>{new Date(invocation.startedAt).toLocaleString()}</time></dd>
        {metadata.durationMs !== null && <><dt>Duration</dt><dd>{metadata.durationMs.toLocaleString()} ms</dd></>}
        {invocation.errorMessage && <><dt>Error</dt><dd className="text-red-300">{invocation.errorMessage}</dd></>}
      </dl>
    </details>
  );
}

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}
