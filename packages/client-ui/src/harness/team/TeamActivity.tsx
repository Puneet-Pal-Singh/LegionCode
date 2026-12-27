import { useContext, useSyncExternalStore } from "react";
import { LoaderCircle } from "lucide-react";
import { TeamRunActivity, action } from "./TeamRunActivity.js";
import { WriterActivity } from "./WriterActivity.js";
import { isWorking, TeamHost, type TeamSession } from "./TeamSession.js";

export function TeamActivity() {
  const team = useContext(TeamHost);
  return team ? <>
    <WriterActivity key={team.owner.sessionId} team={team} />
    <SessionActivity team={team} />
  </> : null;
}

function SessionActivity({ team }: { team: TeamSession }) {
  const state = useSyncExternalStore(team.subscribe, team.snapshot);
  if (state.status !== "offline" && !state.runs.length && !state.pending && !state.waiting && !state.notice && !state.uncertain) return null;
  const blocked = state.status !== "ready" || !!state.pending || !!state.waiting || state.runs.some(isWorking);
  return <section aria-label="Agent activity" className="my-3 grid min-w-0 gap-3 text-sm">
    {[...state.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(run =>
      <TeamRunActivity key={run.id} blocked={blocked || !!state.uncertain} team={team} run={run} />)}
    {state.waiting && <div className="flex items-center gap-2 text-xs text-[var(--lc-color-text-secondary)]">
      <LoaderCircle size={14} className="motion-safe:animate-spin" />
      <span role="status">Confirming the chat turn before scheduling reviews…</span>
      <button type="button" className={action} onClick={team.cancelReview}>Cancel reviews</button>
    </div>}
    {state.pending > 0 && !state.runs.some(isWorking) && <span role="status" className="text-xs text-[var(--lc-color-text-secondary)]">Waiting for agent confirmation…</span>}
    {(state.notice || state.uncertain || state.status === "offline") && <div role="status" className="text-xs text-amber-600">
      {state.notice || (state.resumable ? "Chat turn confirmed. Reviews haven’t started." : state.uncertain ? "Checking delivery…" : state.runs.length
        ? "Live agent updates paused." : "Couldn’t load agent activity. Retrying automatically.")}
      <button type="button" className={action} onClick={team.refresh}>Refresh</button>
      {state.uncertain ? <>
        <button type="button" className={action} onClick={team.resend}
          disabled={blocked}>{state.resumable ? "Resume reviews" : "Retry same request"}</button>
        {state.resumable && <button type="button" className={action} onClick={team.cancelReview}>Cancel reviews</button>}
      </>
        : state.notice && <button type="button" className={action} onClick={team.dismiss}>Dismiss</button>}
    </div>}
  </section>;
}
