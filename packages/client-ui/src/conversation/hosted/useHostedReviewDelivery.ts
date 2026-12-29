import { useContext, useEffect, useRef } from "react";
import { TeamHost, type TeamSession } from "../../harness/team/TeamSession.js";

// A hosted review can outlive the original turn. Only the server writes the
// result. Refresh the canonical transcript once per delivered generation,
// without replacing an active submission or treating a draft as a running job.
export function useHostedReviewDelivery(
  sessionId: string | undefined, threadId: string | null, terminalId: string | undefined,
  idle: boolean, reload: (() => void) | undefined,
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
      for (const run of team.snapshot().runs) {
        if (run.sourceAttempt?.threadId !== threadId || run.execution?.delivery !== "delivered") continue;
        const { generation } = run.execution;
        if ((generations.get(run.id) ?? -1) >= generation) continue;
        generations.set(run.id, generation);
        changed = true;
      }
      if (changed) reload();
    }
    const unsubscribe = team.subscribe(receive);
    receive();
    return unsubscribe;
  }, [team, threadId, idle, reload]);
}
