import { useLayoutEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import { CloudEnvironmentDetails } from "./CloudEnvironmentDetails.js";
import { FolderGit2, GitBranch, RefreshCw } from "lucide-react";
import { HostedWorkspaceConfigurationForm, type HostedWorkspaceConfigurationEditorProps } from "../workspace/HostedWorkspaceConfigurationEditor.js";
import { useHostedWorkspaceConfiguration } from "../workspace/useHostedWorkspaceConfiguration.js";
import { PreferenceGroupView } from "./PreferenceControls.js";

export type Project = Omit<HostedWorkspaceConfigurationEditorProps, "onClose"> & {
  client: HostedWorkspaceConfigurationEditorProps["client"] & Partial<Pick<AppServerClient, "initialize">>;
};

export function CloudProjectSettings({ project, onAdd, status }: {
  project: Project;
  onAdd?: () => void;
  status?: AppServerEnvironmentSnapshot;
}) {
  const editor = useHostedWorkspaceConfiguration(project);
  const { configuration, branchConfirmed, branchState } = editor;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    // Let the native dialog focus the editor's first control on open.
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  return <PreferenceGroupView title="Cloud project">
    <div className="lc-catalog-row">
      <FolderGit2 size={18} aria-hidden />
      <div className="lc-connection-label" role="status">
        <strong>{configuration?.name ?? editor.error?.message ?? "Loading project…"}</strong>
        {configuration && <small>{configuration.repository.fullName}</small>}
      </div>
      {configuration && <button type="button" className="lc-key-action" onClick={() => setOpen(true)}>Edit project</button>}
      {editor.status === "unavailable" && editor.error?.recovery === "reload" &&
        <button type="button" className="lc-key-action" onClick={() => void editor.reload()}>Retry</button>}
      {onAdd && <button type="button" className="lc-key-action" onClick={onAdd}>Add project</button>}
    </div>
    {configuration && <div className="lc-catalog-row">
      <GitBranch size={18} aria-hidden />
      <div className="lc-connection-label">
        <strong>{configuration.selectedBranch}</strong>
        <small role="status">Starting branch · {branchState === "loading" ? "Checking GitHub…"
          : branchState === "error" ? "Check your GitHub connection."
          : branchConfirmed ? "Available on GitHub" : "Couldn’t verify this branch in the first 100 results."}</small>
      </div>
      <button type="button" className="lc-key-action" disabled={branchState === "loading"}
        onClick={() => void editor.reload()}><RefreshCw size={13} aria-hidden /> Refresh</button>
    </div>}
    {project.client.initialize && <CloudEnvironmentDetails check={project.client.initialize} initial={status} />}
    <dialog ref={dialog} aria-label="Cloud project settings"
      className="fixed inset-0 m-auto max-w-[min(42rem,94vw)] w-full bg-transparent text-zinc-100 backdrop:bg-black/70"
      onCancel={event => event.preventDefault()} onClose={() => setOpen(false)}>
      {open && <HostedWorkspaceConfigurationForm editor={editor} onClose={() => {
        dialog.current?.close();
        if (editor.status === "recovery_required") void editor.reload();
        else if (configuration) {
          editor.changeName(configuration.name);
          editor.changeBranch(configuration.selectedBranch);
        }
      }} />}
    </dialog>
  </PreferenceGroupView>;
}
