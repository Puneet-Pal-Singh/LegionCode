import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { ArrowUpLeft, ChevronRight, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";
import { quoteAgentReply, stopHostedWriter } from "@legioncode/sdk";
import { containsTeamCredential, type TurnDiffPayload, type TurnId } from "@repo/platform-protocol";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { action } from "./TeamRunActivity.js";
import { useWriterNavigation, type WriterRow } from "./WriterNavigation.js";
import type { TeamSession } from "./TeamSession.js";

function WriterIcon({ target }: { target: NonNullable<WriterRow["writer"]>["target"] }) {
  const provider = target.harness === "native" ? target.providerId : target.harness;
  return <ProviderIcon providerId={provider === "antigravity" ? "gemini" : provider} className="!size-4" />;
}

function SavedChanges({ team, turnId, label }: { team: TeamSession; turnId: TurnId; label: string }) {
  const [result, setResult] = useState<TurnDiffPayload | "loading" | "unavailable">();
  const [visible, show] = useState(false);
  async function toggle() {
    show(!visible);
    if (visible || (result && result !== "unavailable")) return;
    setResult("loading");
    try {
      const { diff } = await team.owner.client.getTurnDiff({ turnId });
      setResult(diff?.turnId === turnId ? diff : "unavailable");
    } catch {
      setResult("unavailable");
    }
  }
  return <>
    <button type="button" aria-expanded={visible} className={action} onClick={() => void toggle()}>
      <ChevronRight aria-hidden size={13} className={visible ? "rotate-90" : ""} /> Saved changes
    </button>
    {visible && <div className="w-full min-w-0 px-2 pb-2">
      {result === "loading" ? <span role="status">Loading saved changes…</span> :
        !result || result === "unavailable" ? <p role="status">Couldn’t read this turn’s changes. Reopen to retry.</p> :
        !result.files.length && !result.patch ? <p>No files changed.</p> :
        <div className="grid min-w-0 gap-1">
          <span className="flex flex-wrap items-center gap-2 tabular-nums">
            {result.files.length} {result.files.length === 1 ? "file" : "files"}
            {result.files.length > 0 && result.files.every(file => file.additions !== null && file.deletions !== null) && <>
              <span className="text-emerald-400">+{result.files.reduce((sum, file) => sum + (file.additions ?? 0), 0)}</span>
              <span className="text-red-400">−{result.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)}</span>
            </>}
            Child checkout only
          </span>
          {result.patch ? <pre tabIndex={0} aria-label="Saved patch" className="max-h-64 overflow-auto rounded-md bg-black/20 p-2 text-xs">{result.patch}</pre>
            : <p>Open the child for file details.</p>}
          {result.patch && result.patch.length <= 24_000 && !containsTeamCredential(result.patch) &&
            <button type="button" className={action + " w-fit"} onClick={() => team.insert(quoteAgentReply(label, result.patch))}>
              Insert patch into draft
            </button>}
        </div>}
    </div>}
  </>;
}

function StopWriter({ team, child, runId, refresh }: {
  team: TeamSession; child: WriterRow; runId: string; refresh: () => Promise<void>;
}) {
  const [state, setState] = useState<"idle" | "pending" | "sent" | "unknown">("idle");
  async function stop() {
    if (state !== "idle") return;
    setState("pending");
    try {
      await stopHostedWriter(team.owner.client, { parentSessionId: team.owner.sessionId,
        workspaceId: team.owner.workspaceId, childSessionId: child.id, runId });
      setState("sent");
    } catch { setState("unknown"); }
    await refresh();
  }
  return state === "unknown" ? <span role="alert" className="px-2 text-amber-400">Stop unconfirmed. Check child chat.</span>
    : <button type="button" className={action} onClick={() => void stop()} disabled={state !== "idle"}
      aria-label={"Stop " + (child.name ?? child.title ?? "writer")}>
      {state === "sent" ? "Stop requested" : state === "pending" ? "Stopping…" : "Stop"}
    </button>;
}

function status(row: WriterRow) {
  if (row.waitingForInputTurnId) return "Needs input";
  if (row.status === "waiting_for_approval") return "Needs approval";
  if (row.status === "running") return "Working";
  if (row.status === "paused") return "Paused";
  if (row.status === "failed") return "Failed";
  if (row.lastTerminalTurn?.outcome === "stopped") return "Stopped";
  if (row.status === "completed") return "Completed";
  return "Idle";
}

export function WriterActivity({ team }: { team: TeamSession }) {
  const links = useWriterNavigation(team);
  const [expanded, setExpanded] = useState<boolean>();
  const { writersStale: stale, restoredWriters } = useSyncExternalStore(team.subscribe, team.snapshot);
  useEffect(() => {
    if (restoredWriters && links && team.snapshot().restoredWriters) void team.refreshWriters(links.refresh);
  }, [links, restoredWriters, team]);
  const panel = useId();
  if (!links) return null;
  const { current, parent, children, open, refresh: reload } = links;
  const refresh = () => team.refreshWriters(reload);
  if (current.writer) return <div className="my-2 flex flex-wrap items-center gap-2 text-xs">
    <WriterIcon target={current.writer.target} />
    <span className="max-w-44 truncate">{current.writer.label}</span>
    <GitBranch aria-hidden size={14} /> Isolated checkout
    {parent ? <button type="button" className={action} onClick={() => open(parent.id)}>
      <ArrowUpLeft size={14} /> Back to parent
    </button> : <span>Parent chat unavailable</span>}
  </div>;
  if (!children.length) return stale ? <p className="text-xs text-amber-400" role="status">
    Couldn’t load writer chats. Check their status before launching again.
    <button type="button" className={action} onClick={() => void refresh()}>Refresh writers</button>
  </p> : null;
  const working = children.filter(row => row.status === "running" && !row.waitingForInputTurnId).length;
  const waiting = children.filter(row => row.status === "waiting_for_approval" || row.waitingForInputTurnId).length;
  const visible = expanded ?? (working + waiting > 0);
  return <section aria-label="Writable subagents" className="my-3 grid gap-1.5 text-xs">
    <div className="flex items-center gap-2">
      <button type="button" aria-controls={panel} aria-expanded={visible} onClick={() => setExpanded(!visible)}
        className={action + " flex-wrap !gap-2 !px-0"}>
        <span className="flex -space-x-1.5" aria-hidden>
          {children.slice(0, 3).map(child => <span key={child.id} className="grid size-6 place-items-center rounded-full bg-[var(--lc-color-surface-elevated)] ring-2 ring-[var(--lc-color-background)]">
            <WriterIcon target={child.writer!.target} />
          </span>)}
          {children.length > 3 && <span className="grid size-6 place-items-center rounded-full bg-[var(--lc-color-surface-elevated)]">+{children.length - 3}</span>}
        </span>
        <span className="grid text-left">
          <strong className="font-medium text-[var(--lc-color-text-primary)]">{children.length} {children.length === 1 ? "writer" : "writers"}</strong>
          <span aria-live="polite" className={waiting ? "text-amber-400" : working ? "text-[var(--lc-color-accent)]" : ""}>
            {waiting === 1 ? "1 needs attention" : waiting ? waiting + " need attention" : working ? working + " working" : "Separate checkouts"}
          </span>
        </span>
        <ChevronRight aria-hidden size={14} className={visible ? "rotate-90" : ""} />
      </button>
      <button type="button" aria-label="Refresh writers" className={action + " ml-auto"} onClick={() => void refresh()}>
        <RefreshCw size={13} />
      </button>
    </div>
    {stale && <p role="status" className="text-amber-400">Couldn’t refresh writers. Showing the last synced status.</p>}
    <div id={panel} hidden={!visible} className="min-w-0 space-y-1 border-l border-[var(--lc-color-border-subtle)] pl-2">
    {children.map(row => {
      const writer = row.writer!;
      const terminal = row.lastTerminalTurn;
      return <article key={row.id} className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-[var(--lc-color-border-subtle)]">
        <button type="button" className={action + " min-w-0 flex-1 basis-56 py-2 text-left"} onClick={() => open(row.id)}>
          <WriterIcon target={writer.target} />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate font-medium text-[var(--lc-color-text-primary)]">{row.name ?? row.title}</span>
            <span className="truncate">{writer.label} · {writer.target.modelId}</span>
          </span>
          {row.status === "running" && <LoaderCircle aria-hidden size={13} className="motion-safe:animate-spin" />}
          <span className="shrink-0" aria-live="polite">{status(row)}</span>
          <ChevronRight size={14} />
        </button>
        {row.activeRunId && (row.status === "running" || row.status === "waiting_for_approval" || row.waitingForInputTurnId) &&
          <StopWriter key={row.activeRunId} team={team} child={row} runId={row.activeRunId} refresh={refresh} />}
        {!row.activeRunId && terminal && <SavedChanges key={terminal.turnId}
          team={team} turnId={terminal.turnId} label={writer.label} />}
      </article>;
    })}
    </div>
  </section>;
}
