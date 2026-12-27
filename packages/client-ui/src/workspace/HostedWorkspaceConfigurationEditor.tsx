import { useId } from "react";
import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { WorkspaceBranchField } from "./WorkspaceBranchField.js";
import { WorkspaceDialogFrame } from "./WorkspaceDialogFrame.js";
import { useHostedWorkspaceConfiguration, type HostedWorkspaceConfigurationClient } from "./useHostedWorkspaceConfiguration.js";

export interface HostedWorkspaceConfigurationEditorProps {
  client: HostedWorkspaceConfigurationClient;
  workspaceId: string;
  /** Changes when the authenticated account/session or hosted environment changes. */
  scopeKey: string;
  onClose: () => void;
  onSaved?: (configuration: HostedWorkspaceConfiguration) => void | Promise<void>;
}

/** Hosts mount this in their existing modal/portal, with their authenticated SDK binding. */
export function HostedWorkspaceConfigurationEditor(props: HostedWorkspaceConfigurationEditorProps) {
  const editor = useHostedWorkspaceConfiguration(props);
  return <HostedWorkspaceConfigurationForm editor={editor} onClose={props.onClose} />;
}

export function HostedWorkspaceConfigurationForm({ editor, onClose }: {
  editor: ReturnType<typeof useHostedWorkspaceConfiguration>;
  onClose: () => void;
}) {
  const titleId = useId();
  const nameId = useId();
  const visible = editor.configuration !== null;
  const defaultBranch = editor.configuration?.repository.defaultBranch;
  const locked = editor.status !== "ready";

  const close = () => {
    if (editor.status === "saving") return;
    const changed = editor.configuration && (editor.name !== editor.configuration.name ||
      editor.branch !== editor.configuration.selectedBranch);
    if (!changed || window.confirm("Discard unsaved project changes?")) onClose();
  };
  return (
    <WorkspaceDialogFrame labelledBy={titleId} onClose={close} closeDisabled={editor.status === "saving"} closeLabel="Close project settings">
      <section className="flex min-h-0 flex-col overflow-y-auto px-5 py-6 sm:px-7">
        <div className="shrink-0 pr-10">
          <h1 id={titleId} className="text-2xl font-medium tracking-tight sm:text-[28px] sm:leading-[34px]">Project settings</h1>
          <p className="mt-2 text-sm lc-dialog-muted">Name and starting branch for future tasks.</p>
        </div>
        {editor.status === "loading" ? (
          <p role="status" className="flex min-h-32 items-center gap-2 text-sm lc-dialog-muted">
            Loading project settings…
          </p>
        ) : null}
        {visible ? (
          <form className="mt-7 min-w-0 space-y-5" onSubmit={(event) => { event.preventDefault(); void editor.save(); }}>
            <p className="truncate text-sm lc-dialog-muted">{editor.configuration?.repository.fullName}</p>
            <div>
              <label htmlFor={nameId} className="mb-1.5 block text-sm lc-dialog-muted">Project name</label>
              <input id={nameId} value={editor.name} onChange={(event) => editor.changeName(event.target.value)}
                required maxLength={200} disabled={locked}
                className="lc-dialog-control h-10 w-full px-3 text-sm disabled:opacity-40" />
            </div>
            <WorkspaceBranchField state={editor.branchState} value={editor.branch} branches={editor.branches}
              defaultBranch={editor.configuration?.repository.defaultBranch ?? ""} disabled={locked}
              onChange={editor.changeBranch} onRetry={editor.retryBranches} />
            {defaultBranch && editor.branchState === "ready" &&
              editor.branch !== defaultBranch &&
              editor.branches.some(branch => branch.name === defaultBranch) &&
              <button type="button" className="lc-dialog-muted text-sm hover:underline" disabled={locked}
                onClick={() => editor.changeBranch(defaultBranch)}>
                Use repository default ({defaultBranch})
              </button>}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--lc-color-border-subtle)] pt-4">
              <button type="button" onClick={close} disabled={editor.status === "saving"} className="lc-dialog-button px-3 py-2 text-sm">{editor.notice ? "Done" : "Cancel"}</button>
              <button type="submit" disabled={!editor.canSave}
                className="lc-dialog-primary flex min-h-11 items-center justify-center gap-2 px-5 text-sm font-semibold disabled:cursor-not-allowed">
                {editor.status === "saving" ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        ) : null}
        {editor.error ? (
          <div className="mt-4 space-y-2">
            <p role="alert" className="text-xs text-red-300">{editor.error.message}</p>
            {editor.error.recovery === "reload" ? (
              <button type="button" onClick={() => void editor.reload()} className="lc-dialog-button min-h-10 px-3 text-sm">Reload saved settings</button>
            ) : null}
          </div>
        ) : null}
        {editor.notice ? <p role="status" className="mt-4 text-xs lc-dialog-muted">{editor.notice}</p> : null}
      </section>
    </WorkspaceDialogFrame>
  );
}
