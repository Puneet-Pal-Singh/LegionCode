import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../actionStyles.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { useId, useState } from "react";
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
  const [discarding, setDiscarding] = useState(false);
  const titleId = useId();
  const nameId = useId();
  const visible = editor.configuration !== null;
  const defaultBranch = editor.configuration?.repository.defaultBranch;
  const locked = editor.status !== "ready";

  const close = () => {
    if (editor.status === "saving") return;
    const changed = editor.configuration && (editor.name !== editor.configuration.name ||
      editor.branch !== editor.configuration.selectedBranch);
    if (changed) setDiscarding(true);
    else onClose();
  };
  return (
    <WorkspaceDialogFrame labelledBy={titleId} onClose={close} closeDisabled={editor.status === "saving"} closeLabel="Close project settings">
      {discarding && <EnvironmentDialog title="Discard project changes?" danger action="Discard changes" width={420}
        close={() => setDiscarding(false)} save={onClose}>
        The project name and starting branch will return to their saved values.
      </EnvironmentDialog>}
      <section className="flex min-h-0 flex-col overflow-y-auto p-5 sm:p-6">
        <div className="shrink-0 pr-10">
          <h1 id={titleId} className="text-lg font-semibold tracking-tight">Project settings</h1>
          <p className="mt-2 text-sm text-zinc-400">Name and starting branch for future tasks.</p>
        </div>
        {editor.status === "loading" ? (
          <p role="status" className="flex min-h-32 items-center gap-2 text-sm text-zinc-400">
            Loading project settings…
          </p>
        ) : null}
        {visible ? (
          <form className="mt-7 min-w-0 space-y-5" onSubmit={(event) => { event.preventDefault(); void editor.save(); }}>
            <p className="truncate text-sm text-zinc-400">{editor.configuration?.repository.fullName}</p>
            <div>
              <label htmlFor={nameId} className="mb-1.5 block text-sm text-zinc-400">Project name</label>
              <input id={nameId} value={editor.name} onChange={(event) => editor.changeName(event.target.value)}
                required maxLength={200} disabled={locked}
                className="h-10 w-full ui-input px-3 text-sm disabled:opacity-40" />
            </div>
            <WorkspaceBranchField state={editor.branchState} value={editor.branch} branches={editor.branches}
              defaultBranch={editor.configuration?.repository.defaultBranch ?? ""} disabled={locked}
              onChange={editor.changeBranch} onRetry={editor.retryBranches} />
            {defaultBranch && editor.branchState === "ready" &&
              editor.branch !== defaultBranch &&
              editor.branches.some(branch => branch.name === defaultBranch) &&
              <button type="button" className="text-sm text-zinc-300 hover:underline" disabled={locked}
                onClick={() => editor.changeBranch(defaultBranch)}>
                Use repository default ({defaultBranch})
              </button>}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-800 pt-4">
              <button type="button" onClick={close} disabled={editor.status === "saving"} className={SECONDARY_BUTTON}>{editor.notice ? "Done" : "Cancel"}</button>
              <button type="submit" disabled={!editor.canSave}
                className={PRIMARY_BUTTON}>
                {editor.status === "saving" ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        ) : null}
        {editor.error ? (
          <div className="mt-4 space-y-2">
            <p role="alert" className="text-xs text-rose-300">{editor.error.message}</p>
            {editor.error.recovery === "reload" ? (
              <button type="button" onClick={() => void editor.reload()} className="min-h-10 text-sm text-zinc-300 underline hover:text-white">Reload saved settings</button>
            ) : null}
          </div>
        ) : null}
        {editor.notice ? <p role="status" className="mt-4 text-xs text-zinc-400">{editor.notice}</p> : null}
      </section>
    </WorkspaceDialogFrame>
  );
}
