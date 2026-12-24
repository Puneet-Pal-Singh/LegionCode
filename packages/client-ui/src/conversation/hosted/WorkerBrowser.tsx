import { useCallback, useState } from "react";
import type { HostedSession } from "@repo/platform-protocol";
import { CloudDesktop } from "../../workspace/CloudDesktop.js";
import type { Inspect } from "../../workspace/CloudInspection.js";
import type { CloudHost } from "./cloudDispatch.js";

const report = () => {};

// Keep frames in the authenticated viewer only. Closing this group releases
// control without interrupting the worker or changing the selected thread.
export function WorkerBrowser({ host, session, history }: {
  host: CloudHost; session: HostedSession; history: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const { client } = host;
  const { id, activeRunId, latestRunId } = session;
  const available = !!activeRunId && activeRunId === latestRunId && session.userId === host.owner &&
    session.dispatch?.destination.authority === "workspace" && typeof client.inspectCheckout === "function";
  const inspect = useCallback<Inspect>(async operation => {
    if (!available || !activeRunId || operation.kind !== "desktop") throw new Error("Viewer unavailable");
    return client.inspectCheckout({ sessionId: id, runId: activeRunId, operation });
  }, [available, activeRunId, client, id]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">Cloud browser · {history.at(-1)}</summary>
    <ol aria-label="Browser action history">{history.map((line, i) => <li key={i}>{line}</li>)}</ol>
    {open && (available ? <CloudDesktop inspect={inspect} report={report} /> :
      <p>Live view unavailable for this checkout. No browser frames were saved.</p>)}
  </details>;
}
