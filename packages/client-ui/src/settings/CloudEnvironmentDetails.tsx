import { useEffect, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import { HardDrive, Monitor, Terminal } from "lucide-react";
import { PreferenceGroupView } from "./PreferenceControls.js";
import type { SettingsEnvironment } from "./EnvironmentSettings.js";

type Check = AppServerClient["initialize"];

export function CloudComputerSettings({ environment, onProjects }: {
  environment?: SettingsEnvironment;
  onProjects: () => void;
}) {
  const hosted = environment?.kind === "cloud" ? environment : undefined;
  const check = environment?.project?.client.initialize;
  return <>
    <PreferenceGroupView title="Connection">
      {check ? <CloudEnvironmentDetails check={check} initial={hosted?.status} /> :
        <div className="lc-catalog-row">
          <Monitor size={18} aria-hidden />
          <div className="lc-connection-label">
            <strong>No Cloud project open</strong>
            <small>Open a project to check its connection.</small>
          </div>
          <button type="button" className="lc-key-action" onClick={onProjects}>LegionCode Cloud</button>
        </div>}
    </PreferenceGroupView>
    <PreferenceGroupView title="Workspace">
      <div className="lc-catalog-row">
        <Monitor size={18} aria-hidden />
        <div className="lc-connection-label">
          <strong>Linux</strong>
          <small>Each run starts in an isolated workspace.</small>
        </div>
      </div>
      <div className="lc-catalog-row">
        <Terminal size={18} aria-hidden />
        <div className="lc-connection-label">
          <strong>Included tools</strong>
          <small>Node.js 22, npm, TypeScript, Python 3, pip, GCC, Git, GitHub CLI, ripgrep and jq</small>
        </div>
      </div>
      <div className="lc-catalog-row">
        <HardDrive size={18} aria-hidden />
        <div className="lc-connection-label">
          <strong>Environment storage</strong>
          <small>Install dependencies inside the checkout. Snapshots exclude system packages, home directories and running processes.</small>
        </div>
        {environment?.project && <button type="button" className="lc-key-action" onClick={onProjects}>Manage environments</button>}
      </div>
    </PreferenceGroupView>
  </>;
}

function CloudEnvironmentDetails({ check, initial }: {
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
    <Monitor size={18} aria-hidden />
    <div className="lc-connection-label">
      {status ? <>
        <strong role="status" className="inline-flex items-center gap-2">
          <i aria-hidden className="size-2 rounded-full bg-emerald-400" />Connected
        </strong>
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer">Connection details</summary>
          <small>Server {status.serverVersion} · Protocol {status.protocolVersion}</small>
          {status.unavailableCapabilities.map(({ capability, reason }) =>
            <small key={capability}>{capability} unavailable · {reason}</small>)}
          {status.capabilities.length > 0 && <small>Available · {status.capabilities.join(", ")}</small>}
        </details>
      </> : status === null ? <strong role="alert">Couldn’t connect to Cloud.</strong>
        : <strong role="status">Checking connection…</strong>}
    </div>
    <button type="button" className="lc-key-action" disabled={status === undefined}
      onClick={() => setAttempt(attempt + 1)}>{status === null ? "Retry" : "Check connection"}</button>
  </div>;
}
