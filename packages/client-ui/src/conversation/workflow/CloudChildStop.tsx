import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export function CloudChildStop({ agent }: { agent: Subagent }) {
  const commands = useSubagentWorkspace()?.commands;
  if (!commands || commands.id !== agent.id) return null;
  const state = commands.stopping;
  return (
    <div className="text-right text-xs">
      <button type="button" disabled={state === "pending"} onClick={() => void commands.stop()}
        aria-label={"Stop " + agent.name}
        className="rounded-lg px-2 py-1 hover:bg-white/10 disabled:opacity-50">
        {state === "pending" ? "Stopping…" : state === "error" ? "Retry stop" : "Stop"}
      </button>
      {state === "error" && <p role="alert" className="text-amber-300">Stop unconfirmed</p>}
    </div>
  );
}
