import { useId, useState } from "react";
import { ArrowDownToLine, Check, ChevronRight, CircleAlert, CircleStop, Clock, Copy, LoaderCircle, RotateCw, Square } from "lucide-react";
import { quoteAgentReply, type HarnessTeamChild, type HarnessTeamRun } from "@legioncode/sdk";
import { canSynthesizeTeam } from "@repo/platform-protocol";
import { MarkdownMessageContent } from "../../conversation/chat-message/MessageContent.js";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { containsCredential } from "./reviewSource.js";
import { TeamFollowUp } from "./TeamFollowUp.js";
import { isWorking, type TeamSession } from "./TeamSession.js";

const focus = "rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lc-color-focus)]";
export const action = focus + " inline-flex min-h-8 items-center gap-1.5 px-2 text-xs text-[var(--lc-color-text-secondary)] hover:bg-[var(--lc-color-surface-elevated)] hover:text-[var(--lc-color-text-primary)] disabled:opacity-50";
type ActivityRun = HarnessTeamRun & { sourceStatus?: "waiting" | "ready" | "unavailable" };
type RunProps = { run: ActivityRun; team: TeamSession; blocked: boolean };

function roleLabel(role: HarnessTeamChild["role"]) {
  switch (role) {
    case "lead": return "Lead";
    case "reviewer": return "Reviewer";
    case "synthesis": return "Final answer";
  }
}

function quotedResult(child: HarnessTeamChild) {
  return child.state === "completed" ? quoteAgentReply(child.target.label, child.output ?? "") : "";
}

function Avatar({ child }: { child: HarnessTeamChild }) {
  const provider = child.target.harness === "antigravity" ? "gemini" : child.target.harness;
  return <span title={child.target.label} className="inline-flex shrink-0 rounded-full border-2 border-[var(--lc-color-background)] bg-[var(--lc-color-surface-elevated)]">
    <ProviderIcon providerId={provider} className="!text-[var(--lc-color-text-primary)]" />
  </span>;
}

const icons = {
  queued: Clock, running: LoaderCircle, completed: Check, failed: CircleAlert,
  stopped: CircleStop, interrupted: CircleAlert,
};

function State({ state }: Pick<HarnessTeamChild, "state">) {
  const Icon = icons[state];
  return <span className="inline-flex items-center gap-1 capitalize">
    <Icon aria-hidden size={13} className={state === "running" ? "motion-safe:animate-spin" :
      state === "completed" ? "text-[var(--lc-color-accent)]" :
      state === "failed" || state === "interrupted" ? "text-amber-500" : ""} />
    {state}
  </span>;
}

function phase(run: ActivityRun, reviewers: HarnessTeamChild[]) {
  const active = run.children.find(child => child.state === "running") ??
    run.children.find(child => child.state === "queued");
  if (run.sourceStatus === "unavailable") return "Saved chat unavailable";
  if (!active) {
    const outcomes = ["interrupted", "stopped", "failed"] as const;
    const outcome = outcomes.find(state => run.children.some(child => child.state === state));
    if (outcome) return "Run " + outcome;
    if (run.children.some(child => child.role === "synthesis")) return "Final answer ready";
    return reviewers.length ? "Review complete" : "Reply ready";
  }
  if (run.sourceStatus === "waiting") return "Waiting for saved chat";
  const queued = active.state === "queued";
  switch (active.role) {
    case "lead":
      if (reviewers.length) return queued ? "Proposal queued" : "Drafting proposal";
      return queued ? "Reply queued" : "Writing reply";
    case "reviewer":
      if (queued) return "Review queued";
      return reviewers.filter(child => child.state === "running").length > 1 ? "Reviewing in parallel" : "Reviewing";
    case "synthesis": return queued ? "Final answer queued" : "Writing final answer";
  }
}

function Summary({ run, reviewers }: { run: ActivityRun; reviewers: HarnessTeamChild[] }) {
  const issues = (["failed", "interrupted", "stopped"] as const).filter(state =>
    run.children.some(child => child.state === state));
  return <span role="status" className="grid min-w-0 gap-0.5">
    <strong className="text-sm font-medium">{phase(run, reviewers)}</strong>
    <span className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--lc-color-text-secondary)]">
      {run.sourceStatus === "ready" && <span>Saved chat ready</span>}
      {reviewers.length > 0 && <span className="tabular-nums">
        {reviewers.filter(child => child.state === "completed").length} of {reviewers.length} {reviewers.length === 1 ? "reviewer" : "reviewers"} finished
      </span>}
      {issues.map(state => <span key={state} className="inline-flex items-center gap-1">
        {run.children.filter(child => child.state === state).length} <State state={state} />
      </span>)}
    </span>
  </span>;
}

export function TeamRunActivity({ run, team, blocked }: RunProps) {
  const source = run.replyTo && team.snapshot().runs.find(item => item.id === run.replyTo?.runId)
    ?.children.find(child => child.id === run.replyTo?.childId);
  const count = run.children.length;
  const [expanded, setExpanded] = useState(count === 1);
  const panel = useId();
  const finalAnswer = run.children.find(child => child.role === "synthesis");
  const reviewers = run.children.filter(child => child.role === "reviewer");
  const reviews = reviewers.map(quotedResult).filter(Boolean);
  const bundle = reviews.join("\n\n");
  const sensitive = containsCredential("", bundle);
  return <article className="grid min-w-0 gap-2 text-[var(--lc-color-text-primary)]">
    {source && <details className="min-w-0 text-xs text-[var(--lc-color-text-secondary)]">
      <summary className="cursor-pointer">Following up on {source.target.label}</summary>
      <blockquote className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap border-l pl-3 [overflow-wrap:anywhere]">{source.output}</blockquote>
    </details>}
    {!run.sourceTurnId && <div className="min-w-0 max-w-[90%] justify-self-end whitespace-pre-wrap rounded-2xl bg-[var(--lc-color-surface-elevated)] px-4 py-2.5 [overflow-wrap:anywhere]">{run.prompt}</div>}
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={focus + " flex min-w-0 items-center gap-2 p-1 text-left hover:bg-[var(--lc-color-surface)]"}
        aria-controls={panel} aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
        <span className="flex -space-x-2">{run.children.map(child => <Avatar key={child.id} child={child} />)}</span>
        <Summary run={run} reviewers={reviewers} />
        <ChevronRight aria-hidden size={14} className={"shrink-0 motion-safe:transition-transform " + (expanded ? "rotate-90" : "")} />
      </button>
      {isWorking(run) && <button type="button" className={action} onClick={() => void team.command({ type: "stop", runId: run.id })}>
        <Square size={10} /> Stop all</button>}
      {!isWorking(run) && bundle && <button type="button" className={action} disabled={sensitive}
        title="Append completed reviews to your draft without sending" onClick={() => team.insert(bundle)}>
        <ArrowDownToLine size={13} /> Bring reviews to chat ({reviews.length})
      </button>}
    </div>
    {sensitive && <p role="status" className="text-xs">A review may contain credentials. Select safe excerpts manually.</p>}
    <div id={panel} hidden={!expanded} className="min-w-0 space-y-2 border-l border-[var(--lc-color-border-subtle)] pl-3">
      {run.children.filter(child => child.role !== "synthesis").map(child => <Child expanded={expanded} key={child.id} child={child} team={team} run={run} blocked={blocked} />)}
    </div>
    {finalAnswer && <Child child={finalAnswer} expanded team={team} run={run} blocked={blocked} />}
  </article>;
}

function Child({ child, team, run, blocked, expanded }: RunProps & { child: HarnessTeamChild; expanded: boolean }) {
  const [copied, setCopied] = useState("");
  const busy = child.state === "queued" || child.state === "running";
  const quote = quotedResult(child);
  const sensitive = containsCredential("", quote);
  async function copy() {
    try {
      await navigator.clipboard.writeText(quote);
      setCopied("Copied");
    } catch { setCopied("Copy unavailable"); }
  }
  return <div className="min-w-0 rounded-xl bg-[var(--lc-color-surface)] p-2.5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--lc-color-text-secondary)]">
      <Avatar child={child} />
      <span className="grid min-w-0 flex-1">
        <strong className="font-medium text-[var(--lc-color-text-primary)]">{child.target.label}</strong>
        {roleLabel(child.role)}
      </span>
      <State state={child.state} />
      {busy && <button type="button" className={action} onClick={() => void team.command({ type: "stop", runId: run.id, childId: child.id })}>
        <Square size={10} /> Stop</button>}
    </div>
    {child.state === "failed" && !isWorking(run) &&
        (!run.sourceStatus || run.sourceStatus === "ready") &&
        (child.role === "reviewer" || (child.role === "synthesis" && canSynthesizeTeam(run))) &&
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[var(--lc-color-text-secondary)]">
          <button type="button" className={action} disabled={blocked} onClick={() => void team.command({
          type: "retry", runId: run.id, childId: child.id, commandId: crypto.randomUUID(),
        })}><RotateCw size={12} /> {child.role === "synthesis" ? "Retry final answer" : "Retry review"}</button>
          <span>Retrying may bill the original account for one more call.</span>
        </div>}
    {child.error && <p className="mt-2 text-xs">{child.error}</p>}
    {expanded && child.output && <div className="mt-2 overflow-x-auto"><MarkdownMessageContent content={child.output} /></div>}
    {sensitive && <p className="mt-2 text-xs">Sharing blocked because this reply may contain credentials.</p>}
    {quote && !sensitive && <>
      <div className="mt-1 flex flex-wrap gap-1">
        <button type="button" className={action} onClick={() => team.insert(quote)}>
          <ArrowDownToLine size={12} /> Insert in chat</button>
        <button type="button" className={action} onClick={() => void copy()}>
          {copied === "Copied" ? <Check size={12} /> : <Copy size={12} />}{copied || "Copy"}</button>
      </div>
      <TeamFollowUp team={team} target={child.target} context={child.output ?? ""} replyTo={{ runId: run.id, childId: child.id }} blocked={blocked} />
    </>}
  </div>;
}
