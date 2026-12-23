import { PickerModal, WorkspaceDialogFrame, useDevicePreferences } from "@legioncode/client-ui";
import { RefreshCw } from "lucide-react";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant, WorkspaceId } from "@repo/platform-protocol";
import { useEffect, useId, useState } from "react";

type Worktrees = Awaited<ReturnType<AppServerClient["listLocalWorkspaceWorktrees"]>>["worktrees"];
type ReadState = { status: "loading" | "error" } | { status: "ready"; worktrees: Worktrees };
const ACTION_CLASS = "ui-control-surface rounded-md px-3 py-1.5 text-sm hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400";

export function DesktopLinkedWorktreePicker({ client, workspace, onClose, onCreate, onChooseFolder, onSelect }: {
  client: Pick<AppServerClient, "listLocalWorkspaceWorktrees">;
  workspace: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt" | "displayName" | "repositoryIdentity">;
  onClose: () => void;
  onCreate: () => void;
  onChooseFolder: () => void;
  onSelect: (workspaceId: WorkspaceId) => void;
}) {
  const titleId = useId();
  const [retry, setRetry] = useState(0);
  const [read, setRead] = useState<ReadState>({ status: "loading" });
  const { workspaceId, grantedAt } = workspace;
  const { worktreeOrder, worktreeLabel, showDetachedWorktrees, confirmWorktreeSwitch } = useDevicePreferences();
  const [selected, setSelected] = useState<WorkspaceId>();
  const [revealDetached, setRevealDetached] = useState(false);
  const hasHidden = read.status === "ready" && !showDetachedWorktrees && read.worktrees.some(item => !item.branch);
  function refresh() {
    setRead({ status: "loading" });
    setSelected(undefined);
    setRetry((attempt) => attempt + 1);
  }
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const rows = read.status === "ready" ? read.worktrees.filter(item =>
    (showDetachedWorktrees || revealDetached || item.branch) &&
    [item.displayName, item.branch ?? "Detached HEAD"].join(" ").toLowerCase().includes(search)) : [];
  const target = confirmWorktreeSwitch && rows.find(row => row.workspaceId === selected);
  if (worktreeOrder !== "default") {
    rows.sort((left, right) => {
      if (worktreeOrder === "branch") {
        if (!left.branch !== !right.branch) return left.branch ? -1 : 1;
        const order = left.branch?.localeCompare(right.branch ?? "") ?? 0;
        if (order) return order;
      }
      return left.displayName.localeCompare(right.displayName);
    });
  }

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
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="min-w-0 truncate text-base font-semibold">Worktrees for {workspace.displayName}</h2>
            <button type="button" aria-label="Refresh worktrees" title="Refresh worktrees"
              className="rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-40"
              disabled={read.status === "loading"} onClick={refresh}><RefreshCw size={15} /></button>
          </div>
          {read.status === "ready" && read.worktrees.length > 0 && (
            <input type="search" value={query} aria-label="Find worktrees" placeholder="Search branches or folders"
              className="ui-control-surface mt-3 w-full rounded-md px-3 py-2 text-sm"
              onChange={event => { setQuery(event.target.value); setSelected(undefined); }} />
          )}
          {hasHidden && <button type="button" className="mt-2 text-xs text-zinc-300 underline underline-offset-4"
            onClick={() => { setRevealDetached(value => !value); setSelected(undefined); }}>
            {revealDetached ? "Hide detached worktrees" : "Show detached worktrees this time"}
          </button>}
        </header>
        <section className="min-h-0 overflow-y-auto px-5 pb-4" aria-busy={read.status === "loading"}>
          {read.status === "loading" && <p role="status" className="text-sm text-zinc-400">Loading worktrees…</p>}
          {read.status === "error" && (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-sm text-zinc-400">Worktrees could not be loaded.</p>
              <button type="button" className={ACTION_CLASS} onClick={refresh}>Retry</button>
            </div>
          )}
          {read.status === "ready" && (rows.length ? (
            <ul className="space-y-1">
              {rows.map(({ workspaceId: id, displayName, branch }) => {
                const branchFirst = worktreeLabel === "branch" && branch;
                const checked = confirmWorktreeSwitch && id === selected;
                return <li key={id}>
                  <button type="button" title={displayName + " · " + (branch ?? "Detached HEAD")}
                    className="ui-popover-item min-h-10 w-full gap-3 text-left aria-pressed:bg-zinc-800"
                    aria-pressed={confirmWorktreeSwitch ? checked : undefined}
                    onClick={() => confirmWorktreeSwitch ? setSelected(checked ? undefined : id) : onSelect(id)}>
                    <span className="min-w-0 flex-1 truncate">{branchFirst ? branch : displayName}</span>
                    <span className="max-w-[45%] truncate text-xs text-zinc-400">{branchFirst ? displayName : branch ?? "Detached HEAD"}</span>
                  </button>
                </li>;
              })}
            </ul>
          ) : <p className="text-sm text-zinc-400">
            {!read.worktrees.length ? "No linked worktrees with saved access."
              : search ? "No worktrees match this search." : "Detached worktrees are hidden in Git & worktrees settings."}
          </p>)}
        </section>
        <footer className="flex items-center justify-end gap-3 border-t border-zinc-800 px-5 py-3">
          {target ? <>
            <p role="status" className="min-w-0 flex-1 break-words text-sm">
              Switch to {target.displayName} ({target.branch ?? "Detached HEAD"})?
            </p>
            <button type="button" className={ACTION_CLASS} onClick={() => setSelected(undefined)}>Cancel</button>
            <button type="button" className={ACTION_CLASS} onClick={() => onSelect(target.workspaceId)}>Switch</button>
          </> : <>
            <button type="button" className={ACTION_CLASS} onClick={onChooseFolder}>Choose folder</button>
            {workspace.repositoryIdentity
              ? <button type="button" className="lc-key-action" onClick={onCreate}>New worktree</button>
              : <span className="lc-settings-note">New worktrees need a recognized Git remote.</span>}
          </>}
        </footer>
      </WorkspaceDialogFrame>
    </PickerModal>
  );
}
