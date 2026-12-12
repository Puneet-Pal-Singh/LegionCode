import { useEffect, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import { EnvironmentStatus } from "../environment/EnvironmentStatus.js";

type Check = AppServerClient["initialize"];

export function CloudEnvironmentDetails({ check, initial }: {
  check: Check;
  initial?: AppServerEnvironmentSnapshot;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    check: Check;
    attempt: number;
    snapshot: AppServerEnvironmentSnapshot | null;
  }>();
  const snapshot = result?.check === check && result.attempt === attempt ? result.snapshot : undefined;
  const reuse = !attempt && initial?.status === "ready" && initial.kind === "hosted";
  const status = reuse ? initial : snapshot;

  useEffect(() => {
    if (reuse) return;
    let active = true;
    void check().then(response => {
      if (response.environment !== "hosted" || !response.environmentId) throw new Error("Missing cloud environment");
      if (active) setResult({ check, attempt, snapshot: {
        kind: response.environment, status: "ready", reason: null,
        serverVersion: response.server.version, protocolVersion: response.protocolVersion,
        capabilities: response.capabilities, unavailableCapabilities: response.unavailableCapabilities,
      } });
    }).catch(() => {
      if (active) setResult({ check, attempt, snapshot: null });
    });
    return () => { active = false; };
  }, [attempt, check, reuse]);

  return <div className="lc-catalog-row">
    <div className="lc-connection-label">
      {status ? <>
        <EnvironmentStatus snapshot={status} />
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer">Environment details</summary>
          <small>Server {status.serverVersion} · Protocol {status.protocolVersion}</small>
          {status.unavailableCapabilities.map(({ capability, reason }) =>
            <small key={capability}>{capability} unavailable · {reason}</small>)}
          {status.capabilities.length > 0 && <small>Available · {status.capabilities.join(", ")}</small>}
        </details>
      </> : status === null ? <strong role="alert">Couldn’t reach the cloud environment.</strong>
        : <strong role="status">Checking the cloud environment…</strong>}
    </div>
    <button type="button" className="lc-key-action" disabled={status === undefined}
      onClick={() => setAttempt(attempt + 1)}>{status === null ? "Retry" : "Check connection"}</button>
  </div>;
}
