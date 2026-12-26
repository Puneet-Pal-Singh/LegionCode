import { useContext, useEffect, useSyncExternalStore } from "react";
import { LoaderCircle } from "lucide-react";
import { TeamRunActivity, action } from "./TeamRunActivity.js";
import type { ChatInterfaceViewProps } from "../../conversation/chat-interface/ChatInterfaceView.js";
import { isWorking, TeamHost, type TeamSession } from "./TeamSession.js";
import { reviewSource } from "./reviewSource.js";

type TurnView = Pick<ChatInterfaceViewProps, "lifecycleProjection" | "chatEntries" | "terminalTurnDiff">;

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

  if (!state.runs.length && !state.pending && !state.waiting && !state.notice && !state.uncertain) return null;
  const blocked = state.status !== "ready" || !!state.pending || !!state.waiting || state.runs.some(isWorking);
  return <section aria-label="Agent activity" className="my-3 grid min-w-0 gap-3 text-sm">
    {[...state.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(run =>
      <TeamRunActivity key={run.id} blocked={blocked || !!state.uncertain} team={team} run={run} />)}
    {state.waiting && <div className="flex items-center gap-2 text-xs text-[var(--lc-color-text-secondary)]">
      <LoaderCircle size={14} className="motion-safe:animate-spin" />
      <span role="status">{turn ? "Reviewers are waiting for the saved result" : "Confirming the chat turn…"}</span>
      <button type="button" className={action} onClick={team.cancelReview}>Cancel reviews</button>
    </div>}
    {state.pending > 0 && !state.runs.some(isWorking) && <span role="status" className="text-xs text-[var(--lc-color-text-secondary)]">Waiting for agent confirmation…</span>}
    {(state.notice || state.uncertain || state.status === "offline") && <div role="status" className="text-xs text-amber-600">
      {state.notice || (state.uncertain ? "Checking delivery…" : "Live agent updates paused.")}
      <button type="button" className={action} onClick={team.refresh}>Refresh</button>
      {state.uncertain ? <button type="button" className={action} onClick={team.resend}
        disabled={blocked}>Retry same request</button>
        : state.notice && <button type="button" className={action} onClick={team.dismiss}>Dismiss</button>}
    </div>}
  </section>;
}
