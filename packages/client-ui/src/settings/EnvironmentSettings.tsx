import { Cloud } from "lucide-react";
import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import { EnvironmentStatus } from "../environment/EnvironmentStatus.js";
import { CloudProjectSettings, type Project } from "./CloudProjectSettings.js";
import { PreferenceGroupView } from "./PreferenceControls.js";
import type { SettingsSection } from "./settingsCatalog.js";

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

export function EnvironmentSettings({ environment, onSelect, onClose }: {
  environment: Extract<SettingsEnvironment, { kind: "cloud" }>;
  onSelect: (section: SettingsSection) => void;
  onClose: () => void;
}) {
  const { chooseProject } = environment;
  const choose = chooseProject && (() => { onClose(); chooseProject(); });
  return <>
    {environment.project ? <CloudProjectSettings
      key={JSON.stringify([environment.project.workspaceId, environment.project.scopeKey])}
      project={environment.project} onAdd={choose} />
      : <PreferenceGroupView title="Current environment">
      <div className="lc-catalog-row">
        <Cloud size={20} aria-hidden />
        <div className="lc-connection-label">
          <strong>Cloud workspace</strong>
          <small>Select a cloud project to edit its name and starting branch.</small>
        </div>
        {choose && <button type="button" className="lc-key-action"
          onClick={choose}>Add project</button>}
      </div>
      {environment.status && <div className="lc-catalog-row"><EnvironmentStatus snapshot={environment.status} /></div>}
    </PreferenceGroupView>}
    {environment.project && !environment.project.client.initialize && environment.status && <EnvironmentStatus snapshot={environment.status} />}
    <PreferenceGroupView title="Cloud settings">
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Providers and models</strong>
          <small>Manage access and model visibility for this project.</small>
        </div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("connect")}>Providers</button>
        <button type="button" className="lc-key-action" onClick={() => onSelect("models")}>Models</button>
      </div>
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Coding agents</strong>
          <small>Use a separate account or subscription in this workspace.</small>
        </div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("agents")}>Manage agents</button>
      </div>
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Cloud account</strong><small>Manage GitHub access for cloud projects.</small></div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("account")}>Manage account</button>
      </div>
    </PreferenceGroupView>
  </>;
}
