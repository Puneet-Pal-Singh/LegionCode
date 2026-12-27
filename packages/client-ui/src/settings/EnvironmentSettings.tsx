import { Cloud } from "lucide-react";
import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import { EnvironmentStatus } from "../environment/EnvironmentStatus.js";
import { CloudProjectSettings, type Project } from "./CloudProjectSettings.js";
import { PreferenceGroupView } from "./PreferenceControls.js";

export type SettingsEnvironment = {
  status?: AppServerEnvironmentSnapshot;
  chooseProject?: () => void;
  kind: "cloud";
  project?: Project;
} | {
  kind: "local";
  chooseRepository?: () => void;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  openCloud?: () => void;
};

export function EnvironmentSettings({ environment, onClose }: {
  environment: SettingsEnvironment;
  onClose: () => void;
}) {
  const local = environment.kind === "local";
  const open = local ? environment.openCloud : environment.chooseProject;
  const choose = open && (() => { onClose(); open(); });
  if (local || !environment.project) {
    return <PreferenceGroupView title="Project">
      <div className="lc-catalog-row">
        <Cloud size={18} aria-hidden />
        <div className="lc-connection-label">
          <strong>{local ? "Working on this computer" : "No project selected"}</strong>
          <small>{local ? "Switch to Cloud to manage repositories, branches and environments."
            : "Choose a GitHub repository to set up a Cloud project."}</small>
        </div>
        {choose && <button type="button" className="lc-key-action"
          onClick={choose}>{local ? "Open Cloud" : "Add project"}</button>}
      </div>
      {!local && environment.status && <EnvironmentStatus snapshot={environment.status} />}
    </PreferenceGroupView>;
  }
  return <>
    <CloudProjectSettings key={JSON.stringify([environment.project.workspaceId, environment.project.scopeKey])}
      project={environment.project} onAdd={choose} />
    {environment.project && !environment.project.client.initialize && environment.status && <EnvironmentStatus snapshot={environment.status} />}
  </>;
}
