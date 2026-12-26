import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export function CloudChildStop({ agent }: { agent: Subagent }) {
  const workspace = useSubagentWorkspace();
  if (!workspace?.stopCloud || !agent.report.cloudTask || agent.report.status !== "working" ||
      workspace.commandTurn !== agent.turnId || workspace.commandAttempt !== agent.attemptId) return null;
  const state = workspace.stops.get(agent.id);
  return (
    <div className="text-right text-xs">
      <button type="button" disabled={state === "pending"} onClick={() => void workspace.stopCloud?.(agent)}
        aria-label={"Stop " + agent.name}
        className="rounded-lg px-2 py-1 hover:bg-white/10 disabled:opacity-50">
        {state === "pending" ? "Stopping…" : state === "error" ? "Retry stop" : "Stop"}
      </button>
      {state === "error" && <p role="alert" className="text-amber-300">Stop unconfirmed</p>}
    </div>
  );
}
