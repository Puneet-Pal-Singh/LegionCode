import { useLayoutEffect, useRef, useState } from "react";
import { Cloud, Laptop } from "lucide-react";
import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions } from "@repo/platform-protocol";
import { EnvironmentStatus } from "../environment/EnvironmentStatus.js";
import { LocalExecutionDetails } from "../environment/LocalExecutionDetails.js";
import { HostedWorkspaceConfigurationEditor, type HostedWorkspaceConfigurationEditorProps } from "../workspace/HostedWorkspaceConfigurationEditor.js";
import { PreferenceGroupView } from "./PreferenceControls.js";
import type { SettingsSection } from "./settingsCatalog.js";

type Project = Omit<HostedWorkspaceConfigurationEditorProps, "onClose">;
export type SettingsEnvironment = {
  status?: AppServerEnvironmentSnapshot;
  chooseProject?: () => void;
} & ({
  kind: "cloud";
  project?: Project;
} | {
  kind: "local";
  name?: string;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  openCloud?: () => void;
});

function ProjectEditor({ project }: { project: Project }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    // Let the native dialog focus the editor's first control on open.
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  return <>
    <button type="button" className="lc-key-action" onClick={() => setOpen(true)}>Edit project</button>
    <dialog ref={dialog} aria-label="Cloud project settings"
      className="fixed inset-0 m-auto max-w-[min(42rem,94vw)] w-full bg-transparent text-zinc-100 backdrop:bg-black/70"
      onCancel={event => event.preventDefault()} onClose={() => setOpen(false)}>
      {open && <HostedWorkspaceConfigurationEditor {...project} onClose={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

export function EnvironmentSettings({ environment, onSelect, onClose }: {
  environment: SettingsEnvironment;
  onSelect: (section: SettingsSection) => void;
  onClose: () => void;
}) {
  const local = environment.kind === "local";
  const Icon = local ? Laptop : Cloud;
  const open = (action: () => void) => { onClose(); action(); };
  return <>
    <PreferenceGroupView title="Current environment">
      <div className="lc-catalog-row">
        <Icon size={20} aria-hidden />
        <div className="lc-connection-label">
          <strong>{local ? environment.name ?? "This computer" : "Cloud workspace"}</strong>
          <small>{local ? "Files and local CLI profiles stay on this computer."
            : environment.project ? "Edit the project name and starting branch for future tasks."
            : "Select a cloud project to edit its name and starting branch."}</small>
        </div>
        {!local && environment.project && <ProjectEditor key={JSON.stringify([environment.project.workspaceId, environment.project.scopeKey])}
          project={environment.project} />}
        {environment.chooseProject && <button type="button" className="lc-key-action"
          onClick={() => environment.chooseProject && open(environment.chooseProject)}>{local ? "Open folder" : "Add project"}</button>}
      </div>
      {environment.status && <div className="lc-catalog-row"><EnvironmentStatus snapshot={environment.status} /></div>}
      {local && environment.commandExecution && <div className="lc-catalog-row">
        <strong className="lc-connection-label">Command execution</strong>
        <LocalExecutionDetails commandExecution={environment.commandExecution} />
      </div>}
    </PreferenceGroupView>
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
        <div className="lc-connection-label"><strong>Cloud account</strong><small>GitHub access and repository picker defaults.</small></div>
        <button type="button" className="lc-key-action" onClick={() => onSelect("account")}>Manage account</button>
        {local && environment.openCloud && <button type="button" className="lc-key-action"
          onClick={() => environment.openCloud && open(environment.openCloud)}>Open Cloud</button>}
      </div>
    </PreferenceGroupView>
  </>;
}
