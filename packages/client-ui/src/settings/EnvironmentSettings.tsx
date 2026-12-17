import { Cloud, Laptop } from "lucide-react";
import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import { EnvironmentStatus } from "../environment/EnvironmentStatus.js";
import { LocalExecutionDetails } from "../environment/LocalExecutionDetails.js";
import { CloudProjectSettings, type Project } from "./CloudProjectSettings.js";
import { PreferenceGroupView } from "./PreferenceControls.js";
import type { SettingsSection } from "./settingsCatalog.js";

export type SettingsEnvironment = {
  status?: AppServerEnvironmentSnapshot;
  chooseProject?: () => void;
} & ({
  kind: "cloud";
  project?: Project;
} | {
  kind: "local";
  chooseRepository?: () => void;
  name?: string;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  openCloud?: () => void;
});

export function EnvironmentSettings({ environment, onSelect, onClose }: {
  environment: SettingsEnvironment;
  onSelect: (section: SettingsSection) => void;
  onClose: () => void;
}) {
  const local = environment.kind === "local";
  const Icon = local ? Laptop : Cloud;
  const { chooseProject } = environment;
  const choose = chooseProject && (() => { onClose(); chooseProject(); });
  return <>
    {!local && environment.project ? <CloudProjectSettings
      key={JSON.stringify([environment.project.workspaceId, environment.project.scopeKey])}
      project={environment.project} onAdd={choose} status={environment.status} />
      : <PreferenceGroupView title="Current environment">
      <div className="lc-catalog-row">
        <Icon size={20} aria-hidden />
        <div className="lc-connection-label">
          <strong>{local ? environment.name ?? "This computer" : "Cloud workspace"}</strong>
          <small>{local ? "Files and local CLI profiles stay on this computer."
            : "Select a cloud project to edit its name and starting branch."}</small>
        </div>
        {choose && <button type="button" className="lc-key-action"
          onClick={choose}>{local ? "Open folder" : "Add project"}</button>}
      </div>
      {environment.status && <div className="lc-catalog-row"><EnvironmentStatus snapshot={environment.status} /></div>}
      {local && environment.commandExecution && <div className="lc-catalog-row">
        <strong className="lc-connection-label">Command execution</strong>
        <LocalExecutionDetails commandExecution={environment.commandExecution} />
      </div>}
    </PreferenceGroupView>}
    {!local && environment.project && !environment.project.client.initialize && environment.status && <EnvironmentStatus snapshot={environment.status} />}
    <PreferenceGroupView title={local ? "Local settings" : "Cloud settings"}>
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Providers and models</strong>
          <small>{local ? "Manage API keys on this computer." : "Manage access and model visibility for this project."}</small>
        </div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("connect")}>Providers</button>
        <button type="button" className="lc-key-action" onClick={() => onSelect("models")}>Models</button>
      </div>
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Coding agents</strong>
          <small>{local ? "Configure executables, sign-in and agent variables." : "Use a separate account or subscription in this workspace."}</small>
        </div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("agents")}>Manage agents</button>
      </div>
      {local && <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Linked worktrees</strong><small>Switch between folders with saved access.</small></div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("git")}>Git &amp; worktrees</button>
      </div>}
      <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Cloud account</strong><small>Manage GitHub access for cloud projects.</small></div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("account")}>Manage account</button>
        {local && <button type="button" className="lc-key-action" onClick={() => onSelect("cloud")}>Cloud settings</button>}
      </div>
    </PreferenceGroupView>
  </>;
}
