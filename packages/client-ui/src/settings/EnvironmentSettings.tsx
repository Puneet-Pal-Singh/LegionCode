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
  project?: Project;
  chooseRepository?: () => void;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  openCloud?: () => void;
};

export function EnvironmentSettings({ environment, onClose }: {
  environment: SettingsEnvironment;
  onClose: () => void;
}) {
  const local = environment.kind === "local";
  const open = local ? environment.chooseRepository ?? environment.openCloud : environment.chooseProject;
  const choose = open && (() => { onClose(); open(); });
  if (!environment.project) {
    return <PreferenceGroupView title="Project">
      <div className="lc-catalog-row">
        <Cloud size={18} aria-hidden />
        <div className="lc-connection-label">
          <strong>No Cloud project selected</strong>
          <small>Choose a GitHub repository to set up a Cloud project.</small>
        </div>
        {choose && <button type="button" className="lc-key-action"
          onClick={choose}>Add project</button>}
      </div>
      {!local && environment.status && <EnvironmentStatus snapshot={environment.status} />}
    </PreferenceGroupView>;
  }
  return <>
    <CloudProjectSettings key={JSON.stringify([environment.project.workspaceId, environment.project.scopeKey])}
      project={environment.project} onAdd={choose} />
    {!local && !environment.project.client.initialize && environment.status && <EnvironmentStatus snapshot={environment.status} />}
  </>;
}
