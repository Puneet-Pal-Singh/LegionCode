import { PickerModal, WorkspaceDialogFrame } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant, WorkspaceId } from "@repo/platform-protocol";
import { useEffect, useId, useState } from "react";

type Worktrees = Awaited<ReturnType<AppServerClient["listLocalWorkspaceWorktrees"]>>["worktrees"];
type ReadState = { status: "loading" | "error" } | { status: "ready"; worktrees: Worktrees };
const ACTION_CLASS = "ui-control-surface rounded-md px-3 py-1.5 text-sm hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400";

export function DesktopLinkedWorktreePicker({ client, workspace, onClose, onChooseFolder, onSelect }: {
  client: Pick<AppServerClient, "listLocalWorkspaceWorktrees">;
  workspace: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt" | "displayName">;
  onClose: () => void;
  onChooseFolder: () => void;
  onSelect: (workspaceId: WorkspaceId) => void;
}) {
  const titleId = useId();
  const [retry, setRetry] = useState(0);
  const [read, setRead] = useState<ReadState>({ status: "loading" });
  const { workspaceId, grantedAt } = workspace;

  useEffect(() => {
    let current = true;
    void client.listLocalWorkspaceWorktrees({ workspaceId, grantedAt }).then(({ worktrees }) => {
      if (current) setRead({ status: "ready", worktrees });
    }, () => {
      if (current) setRead({ status: "error" });
    });
    return () => { current = false; };
  }, [client, workspaceId, grantedAt, retry]);

  return (
    <PickerModal>
      <WorkspaceDialogFrame labelledBy={titleId} onClose={onClose}>
        <header className="px-5 pb-3 pt-5 pr-14">
          <h2 id={titleId} className="text-base font-semibold">Worktrees for {workspace.displayName}</h2>
        </header>
        <section className="min-h-0 overflow-y-auto px-5 pb-4" aria-busy={read.status === "loading"}>
          {read.status === "loading" && <p role="status" className="text-sm text-zinc-400">Loading worktrees…</p>}
          {read.status === "error" && (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-sm text-zinc-400">Worktrees could not be loaded.</p>
              <button type="button" className={ACTION_CLASS} onClick={() => {
                setRead({ status: "loading" });
                setRetry((attempt) => attempt + 1);
              }}>Retry</button>
            </div>
          )}
          {read.status === "ready" && (read.worktrees.length ? (
            <ul className="space-y-1">
              {read.worktrees.map((worktree) => (
                <li key={worktree.workspaceId}>
                  <button type="button" className="ui-popover-item min-h-10 w-full gap-3 text-left"
                    onClick={() => onSelect(worktree.workspaceId)}>
                    <span className="min-w-0 flex-1 truncate">{worktree.displayName}</span>
                    <span className="max-w-[45%] truncate text-xs text-zinc-400">{worktree.branch ?? "Detached HEAD"}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-zinc-400">No linked worktrees with saved access.</p>)}
        </section>
        <footer className="flex justify-end border-t border-zinc-800 px-5 py-3">
          <button type="button" className={ACTION_CLASS} onClick={onChooseFolder}>Choose folder</button>
        </footer>
      </WorkspaceDialogFrame>
    </PickerModal>
  );
}
