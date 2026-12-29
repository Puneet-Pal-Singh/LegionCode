import { useContext, useEffect, useRef } from "react";
import { TeamHost, type TeamSession } from "../../harness/team/TeamSession.js";
import { readMessageMetadata, type ChatInterfaceEntry } from "../chat-interface/chatEntries.js";

function visibleReviews(entries: readonly ChatInterfaceEntry[]) {
  const visible = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind !== "message" || entry.message.role !== "assistant") continue;
    const review = readMessageMetadata(entry.message)?.teamReview;
    if (!review || typeof review !== "object" || !("teamRunId" in review) ||
        !("generation" in review) || !("untrusted" in review) || review.untrusted !== true) continue;
    const { teamRunId, generation } = review;
    if (typeof teamRunId === "string" && typeof generation === "number" && Number.isSafeInteger(generation))
      visible.set(teamRunId, Math.max(visible.get(teamRunId) ?? -1, generation));
  }
  return visible;
}

// A hosted review can outlive the original turn. Only the server writes the
// result. Refresh the canonical transcript once per delivered generation,
// without replacing an active submission or treating a draft as a running job.
export function useHostedReviewDelivery(
  sessionId: string | undefined, threadId: string | null, terminalId: string | undefined,
  idle: boolean, reload: (() => void) | undefined,
  entries: readonly ChatInterfaceEntry[],
) {
  const current = useContext(TeamHost);
  const team = current?.owner.sessionId === sessionId ? current : null;
  const observed = useRef<{ team: TeamSession; generations: Map<string, number> } | null>(null);
  useEffect(() => {
    // Discovery can run during the very first turn, after the initial team
    // read. A terminal event is the point at which reviews become eligible.
    if (team && terminalId) void team.refresh();
  }, [team, terminalId]);

  useEffect(() => {
    if (!team || !threadId || !reload || !idle) return;
    if (observed.current?.team !== team)
      observed.current = { team, generations: new Map() };
    const { generations } = observed.current;
    function receive() {
      if (!team || !reload) return;
      let changed = false;
      let visible: Map<string, number> | undefined;
      for (const run of team.snapshot().runs) {
        if (run.sourceAttempt?.threadId !== threadId || run.execution?.delivery !== "delivered") continue;
        const { generation } = run.execution;
        if ((generations.get(run.id) ?? -1) >= generation) continue;
        generations.set(run.id, generation);
        visible ??= visibleReviews(entries);
        if ((visible.get(run.id) ?? -1) < generation) changed = true;
      }
      if (changed) reload();
    }
    const unsubscribe = team.subscribe(receive);
    receive();
    return unsubscribe;
  }, [team, threadId, idle, reload, entries]);
}
