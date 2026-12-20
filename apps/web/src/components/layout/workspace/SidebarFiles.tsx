import type { FileExplorerEntry, FileExplorerReadPort } from "@legioncode/client-ui";
import { DesktopFileView, DesktopVirtualFileTree } from "@legioncode/client-ui/files";
import { useCallback, useImperativeHandle, useState } from "react";
import { useCheckoutFileList } from "../../useCheckoutFileList";
import type { WorkspaceFilesTreeProps } from "./WorkspaceFilesTree";
import type { SelectedFile } from "./useWorkspaceState";

export type FileSourceChoice = { scope: string; source: "checkout" | "repository" };

interface SidebarFilesProps {
  files: WorkspaceFilesTreeProps;
  selected: SelectedFile | null;
  query: string;
  onQueryChange: (value: string) => void;
  loading: boolean;
  error: string | null;
  open: boolean;
  toggle: () => void;
  choice?: FileSourceChoice;
  onChoose: (choice: FileSourceChoice) => void;
}

export function SidebarFiles({ files, selected, query, onQueryChange, loading, error,
  open, toggle, choice, onChoose }: SidebarFilesProps) {
  const { repo, branch, repoTree, checkoutTurn, sandboxId, runId } = files;
  const checkout = useCheckoutFileList({ sessionId: sandboxId, runId, checkoutTurn });
  const scope = JSON.stringify([checkout.scopeKey, repo?.full_name, branch]);
  const source = selected?.source ?? (choice?.scope === scope ? choice.source :
    checkoutTurn ? "checkout" : "repository");
  const repository = source === "repository";
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    if (repository) files.retryRepoTree();
    else setRevision(value => value + 1);
  };
  useImperativeHandle(files.explorerRef, () => ({ refresh }));

  // GitHub provides one recursive snapshot. Keep nested files searchable before expansion.
  const listRepository = useCallback<FileExplorerReadPort>(async () => {
    const entries: FileExplorerEntry[] = [];
    for (const { path, type } of repoTree) {
      if (type !== "tree" && type !== "blob") continue;
      entries.push({ path, name: path.slice(path.lastIndexOf("/") + 1), type: type === "tree" ? "directory" : "file" });
    }
    return { entries, nextCursor: null, recursive: true };
  }, [repoTree]);

  const available = checkout.enabled && (repository ? repo : checkoutTurn);
  const rail = !available ? (
    <p role="status" className="desktop-file-tree-status">No file source available.</p>
  ) : repository && (files.isLoadingTree || !files.isGitHubLoaded) ? (
    <p role="status" className="desktop-file-tree-status">Loading files…</p>
  ) : repository && files.repoTreeError ? (
    <div role="alert" className="desktop-file-tree-status">
      <p>{files.repoTreeError}</p>
      <button type="button" onClick={refresh}>Retry</button>
    </div>
  ) : (
    <DesktopVirtualFileTree key={JSON.stringify([scope, source, revision])}
      listFiles={repository ? listRepository : checkout.listFiles}
      query={query} onQueryChange={onQueryChange}
      onFileClick={repository ? files.onGitHubFileSelect : files.onLocalFileSelect} />
  );

  return <DesktopFileView
    selectedFile={selected}
    workspaceName={repository ? repo?.name : undefined}
    isLoading={loading} error={error}
    filesOpen={open} onToggleFiles={toggle}
    onRefresh={available ? refresh : undefined}
    primaryFileActions={repo && checkoutTurn && (
      <select aria-label="File source" value={source} disabled={loading}
        className="max-w-28 rounded bg-transparent py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white"
        onChange={event => onChoose({ scope, source: event.target.value === "repository" ? "repository" : "checkout" })}>
        <option value="checkout">Task checkout</option>
        <option value="repository">Repository</option>
      </select>
    )}
    filesRail={<div className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col">{rail}</div>}
  />;
}
