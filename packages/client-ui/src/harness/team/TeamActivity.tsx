import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { ArrowDownToLine, Check, ChevronRight, Copy, LoaderCircle, RotateCw, Square } from "lucide-react";
import { quoteAgentReply, type HarnessTeamChild, type HarnessTeamRun } from "@legioncode/sdk";
import type { ChatInterfaceViewProps } from "../../conversation/chat-interface/ChatInterfaceView.js";
import { MarkdownMessageContent } from "../../conversation/chat-message/MessageContent.js";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { isWorking, TeamHost, type TeamSession } from "./TeamSession.js";
import { reviewSource } from "./reviewSource.js";

type TurnView = Pick<ChatInterfaceViewProps, "lifecycleProjection" | "chatEntries" | "terminalTurnDiff">;
const action = "inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 text-xs text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-40";

export function TeamActivity(props: TurnView) {
  const team = useContext(TeamHost);
  return team ? <SessionActivity team={team} {...props} /> : null;
}

function SessionActivity({ team, lifecycleProjection, chatEntries, terminalTurnDiff }: TurnView & { team: TeamSession }) {
  const state = useSyncExternalStore(team.subscribe, team.snapshot);
  const turn = state.waiting?.turn;
  const projection = !turn ? undefined : lifecycleProjection?.turnId === turn.turnId ? lifecycleProjection :
    chatEntries.find(entry => entry.historyStatus !== "revised" && entry.projection?.turnId === turn.turnId)?.projection;
  const revised = turn && chatEntries.some(entry => entry.historyStatus === "revised" &&
    (entry.projection?.turnId === turn.turnId || (entry.kind === "message" && entry.editTargetTurnId === turn.turnId)));
  const missing = !projection;
  useEffect(() => {
    if (!turn || !missing) return;
    // Allow a delayed projection to arrive after its submission receipt.
    const timer = setTimeout(() => team.settleReview(turn, {
      error: "The saved turn is unavailable. Review the result manually when it appears.",
    }), 60_000);
    return () => clearTimeout(timer);
  }, [team, turn, missing]);
  useEffect(() => {
    if (!turn || !state.waiting) return;
    if (revised || projection?.recovery) {
      team.settleReview(turn, { error: "This turn was revised or needs recovery. No review was sent." });
      return;
    }
    if (!projection?.terminal) return;
    if (projection.runtimeAttempt?.threadId !== turn.threadId || projection.runtimeAttempt.runAttemptId !== turn.runAttemptId) {
      team.settleReview(turn, { error: "Could not verify the completed attempt. No review was sent." });
      return;
    }
    team.settleReview(turn, reviewSource(state.waiting.request, projection, terminalTurnDiff));
  }, [team, turn, state.waiting, revised, projection, terminalTurnDiff]);

  if (!state.runs.length && !state.pending && !state.waiting && !state.notice) return null;
  return <section aria-label="Agent activity" className="my-3 grid min-w-0 gap-3 text-sm">
    {[...state.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(run =>
      <Run key={run.id} team={team} run={run} />)}
    {state.waiting && <div className="flex items-center gap-2 text-xs text-zinc-400">
      <LoaderCircle size={14} className="motion-safe:animate-spin" />
      <span role="status">{turn ? "Reviewers are waiting for the saved result" : "Confirming the chat turn…"}</span>
      <button type="button" className={action} onClick={team.cancelReview}>Cancel reviews</button>
    </div>}
    {state.pending > 0 && !state.runs.some(isWorking) && <span role="status" className="text-xs text-zinc-400">Waiting for agent confirmation…</span>}
    {(state.notice || state.uncertain || state.status === "offline") && <div role="status" className="text-xs text-amber-300">
      {state.notice || (state.uncertain ? "Checking delivery…" : "Live agent updates paused.")}
      <button type="button" className={action} onClick={team.refresh}>Refresh</button>
      {state.uncertain ? <button type="button" className={action} onClick={team.resend}
        disabled={!!state.pending || state.runs.some(isWorking) || state.status !== "ready"}>Retry same request</button>
        : state.notice && <button type="button" className={action} onClick={team.dismiss}>Dismiss</button>}
    </div>}
  </section>;
}

function Run({ run, team }: { run: HarnessTeamRun; team: TeamSession }) {
  const reviewers = run.children.filter(child => child.role === "reviewer");
  const lead = run.children.find(child => child.role === "lead");
  const working = reviewers.filter(child => child.state === "running").length;
  const completed = reviewers.filter(child => child.state === "completed").length;
  const active = isWorking(run);
  const [expanded, setExpanded] = useState(false);
  const summary = active ? working ? working + " working" : "Waiting for lead" :
    completed === reviewers.length ? "Complete" : completed + " of " + reviewers.length + " complete";
  return <article className="grid min-w-0 gap-2">
    {!run.sourceTurnId && <div className="max-w-[90%] justify-self-end whitespace-pre-wrap break-words rounded-2xl bg-white/[.065] px-4 py-2.5">{run.prompt}</div>}
    {lead && <Child child={lead} team={team} run={run} />}
    {reviewers.length > 0 && <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="flex min-w-0 items-center gap-2 rounded-lg py-1 text-left" aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}>
        <span className="flex -space-x-2">{reviewers.map(child =>
          <span key={child.id} className="rounded-full border-2 border-[var(--lc-color-background)] bg-zinc-900">
            <ProviderIcon providerId={child.target.harness === "antigravity" ? "gemini" : child.target.harness} />
          </span>)}</span>
        <span className="grid gap-0.5">
          <strong className="text-xs font-medium">{reviewers.length} {reviewers.length === 1 ? "subagent" : "subagents"}</strong>
          <span role="status" className={active ? "text-xs text-blue-400" : "text-xs text-zinc-400"}>{summary}</span>
        </span>
        <ChevronRight size={13} className={expanded ? "rotate-90" : ""} />
      </button>
      {active && <button type="button" className={action} onClick={() => void team.command({ type: "stop", runId: run.id })}>
        <Square size={10} /> Stop all</button>}
    </div>}
    {expanded && reviewers.map(child => <Child key={child.id} child={child} team={team} run={run} />)}
  </article>;
}

function Child({ child, team, run }: { child: HarnessTeamChild; team: TeamSession; run: HarnessTeamRun }) {
  const [copied, setCopied] = useState("");
  const busy = child.state === "queued" || child.state === "running";
  async function copy() {
    try {
      await navigator.clipboard.writeText(quoteAgentReply(child.target.label, child.output ?? ""));
      setCopied("Copied");
    } catch { setCopied("Copy unavailable"); }
  }
  return <div className="min-w-0 border-l border-white/10 pl-3">
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <ProviderIcon providerId={child.target.harness === "antigravity" ? "gemini" : child.target.harness} />
      <strong className="min-w-0 break-words font-medium">{child.target.label}</strong>
      <span className="ml-1 text-zinc-400">{child.state}</span>
      {busy && <button type="button" className={action} onClick={() => void team.command({ type: "stop", runId: run.id, childId: child.id })}>
        <Square size={10} /> Stop</button>}
      {child.role === "reviewer" && child.state === "failed" && !isWorking(run) &&
        <button type="button" className={action} onClick={() => void team.command({
          type: "retry", runId: run.id, childId: child.id, commandId: crypto.randomUUID(),
        })}><RotateCw size={12} /> Retry review</button>}
      {child.output && <button type="button" className={action}
        onClick={() => team.insert(quoteAgentReply(child.target.label, child.output ?? ""))}>
        <ArrowDownToLine size={12} /> Insert in chat</button>}
      {child.output && <button type="button" className={action} onClick={() => void copy()}>
        {copied === "Copied" ? <Check size={12} /> : <Copy size={12} />}{copied || "Copy"}</button>}
    </div>
    {child.error && <p className="text-xs text-amber-300">{child.error}</p>}
    {child.output && <MarkdownMessageContent content={child.output} />}
  </div>;
}
