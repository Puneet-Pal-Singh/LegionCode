import { InterruptSubagentParamsSchema, workspaceIdFromExternalId } from "@repo/platform-protocol";
import { useState } from "react";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export function CloudChildStop({ agent }: { agent: Subagent }) {
  const owner = useSubagentWorkspace()?.cloudOwner;
  const [state, setState] = useState<"ready" | "pending" | "error">("ready");
  if (!owner || !agent.report.cloudTask || agent.report.status !== "working" ||
      owner.scope.turnId !== agent.turnId || owner.scope.runAttemptId !== agent.attemptId) return null;
  async function stop() {
    if (!owner || state === "pending") return;
    setState("pending");
    try {
      const { workspaceId, sessionId, threadId, runId, turnId, runAttemptId } = owner.scope;
      await owner.client.interruptSubagent(InterruptSubagentParamsSchema.parse({
        workspaceId: workspaceIdFromExternalId(workspaceId), sessionId, threadId, runId,
        turnId, runAttemptId, delegationId: agent.delegationId,
      }));
      // Wait for the authoritative terminal observation before changing status.
    } catch {
      setState("error");
    }
  }
  return (
    <div className="text-right text-xs">
      <button type="button" disabled={state === "pending"} onClick={() => void stop()}
        aria-label={"Stop " + agent.name}
        className="rounded-lg px-2 py-1 hover:bg-white/10 disabled:opacity-50">
        {state === "pending" ? "Stopping…" : state === "error" ? "Retry stop" : "Stop"}
      </button>
      {state === "error" && <p role="alert" className="text-amber-300">Stop unconfirmed</p>}
    </div>
  );
}
