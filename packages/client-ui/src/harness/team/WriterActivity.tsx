import { useState } from "react";
import { ArrowUpLeft, ChevronRight, GitBranch, LoaderCircle, RefreshCw } from "lucide-react";
import { quoteAgentReply } from "@legioncode/sdk";
import { containsTeamCredential, type TurnDiffPayload, type TurnId } from "@repo/platform-protocol";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { action } from "./TeamRunActivity.js";
import { useWriterNavigation, type WriterRow } from "./WriterNavigation.js";
import type { TeamSession } from "./TeamSession.js";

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
          <span>{result.files.length} {result.files.length === 1 ? "file" : "files"} · Child checkout only</span>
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
  if (!links) return null;
  const { current, parent, children, open, refresh } = links;
  if (current.writer) return <div className="my-2 flex flex-wrap items-center gap-2 text-xs">
    <GitBranch aria-hidden size={14} /> Isolated checkout
    {parent ? <button type="button" className={action} onClick={() => open(parent.id)}>
      <ArrowUpLeft size={14} /> Back to parent
    </button> : <span>Parent chat unavailable</span>}
  </div>;
  if (!children.length) return null;
  return <section aria-label="Writable subagents" className="my-3 grid gap-1.5 text-xs">
    <div className="flex items-center gap-2">
      <GitBranch aria-hidden size={15} />
      <strong className="font-medium">{children.length} {children.length === 1 ? "writer" : "writers"}</strong>
      <span className="text-[var(--lc-color-text-secondary)]">Separate checkouts</span>
      <button type="button" aria-label="Refresh writers" className={action + " ml-auto"} onClick={() => void refresh()}>
        <RefreshCw size={13} />
      </button>
    </div>
    {children.map(row => {
      const writer = row.writer!;
      const terminal = row.lastTerminalTurn;
      return <article key={row.id} className="flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-[var(--lc-color-border-subtle)]">
        <button type="button" className={action + " min-w-0 flex-1 basis-56 py-2 text-left"} onClick={() => open(row.id)}>
          <ProviderIcon providerId={writer.target.harness === "antigravity" ? "gemini" : writer.target.harness} />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate font-medium text-[var(--lc-color-text-primary)]">{row.name ?? row.title}</span>
            <span className="truncate">Started with {writer.label} · {writer.target.modelId}</span>
          </span>
          {row.status === "running" && <LoaderCircle aria-hidden size={13} className="motion-safe:animate-spin" />}
          <span className="shrink-0" aria-live="polite">{status(row)}</span>
          <ChevronRight size={14} />
        </button>
        {!row.activeRunId && terminal && <SavedChanges key={terminal.turnId}
          team={team} turnId={terminal.turnId} label={writer.label} />}
      </article>;
    })}
  </section>;
}
