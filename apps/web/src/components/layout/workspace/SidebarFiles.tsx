import type { FileExplorerEntry, FileExplorerReadPort } from "@legioncode/client-ui";
import { DesktopFileView, DesktopVirtualFileTree } from "@legioncode/client-ui/files";
import { useCallback, useImperativeHandle, useState } from "react";
import { useCheckoutFileList } from "../../useCheckoutFileList";
import type { WorkspaceFilesTreeProps } from "./WorkspaceFilesTree";
import { WebFileOpenActions } from "./WebFileOpenActions";
import type { SelectedFile } from "./useWorkspaceState";
import { CheckoutUnavailableError } from "../../../services/api/checkoutReads";

interface SidebarFilesProps {
  files: WorkspaceFilesTreeProps;
  selected: SelectedFile | null;
  query: string;
  onQueryChange: (value: string) => void;
  loading: boolean;
  error: string | null;
  open: boolean;
  toggle: () => void;
}

export function SidebarFiles({ files, selected, query, onQueryChange, loading, error,
  open, toggle }: SidebarFilesProps) {
  const { repo, branch, repoTree, checkoutTurn, sandboxId, runId } = files;
  const { scopeKey, enabled, listFiles } = useCheckoutFileList({ sessionId: sandboxId, runId, checkoutTurn });
  const scope = JSON.stringify([scopeKey, repo?.full_name, branch]);
  // Expiry affects the tree only. Never replace a saved read or retry a
  // failed file read against a different checkout.
  const [expiredScope, setExpiredScope] = useState<string>();
  const expired = Boolean(repo && checkoutTurn && expiredScope === scope);
  const repository = !checkoutTurn || selected?.source === "repository" || expired;
  const listCheckout = useCallback<FileExplorerReadPort>(async (folder, cursor, signal) => {
    try {
      return await listFiles(folder, cursor, signal);
    } catch (cause) {
      if (!signal.aborted && cause instanceof CheckoutUnavailableError) setExpiredScope(scope);
      throw cause;
    }
  }, [listFiles, scope]);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    if (expired && selected?.source !== "repository") setExpiredScope(undefined);
    else if (repository) files.retryRepoTree();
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

  const available = enabled && (repository ? repo : checkoutTurn);
  const rail = !available ? (
    <p role="status" className="desktop-file-tree-status">No file source available.</p>
  ) : repository && (files.isLoadingTree || !files.isGitHubLoaded) ? (
    <p role="status" className="desktop-file-tree-status">Loading files…</p>
  ) : repository && files.repoTreeError ? (
    <div role="alert" className="desktop-file-tree-status">
      <p>{files.repoTreeError}</p>
      <button type="button" onClick={files.retryRepoTree}>Retry</button>
    </div>
  ) : (
    <DesktopVirtualFileTree key={JSON.stringify([scope, repository, revision])}
      listFiles={repository ? listRepository : listCheckout}
      query={query} onQueryChange={onQueryChange}
      onFileClick={repository ? files.onGitHubFileSelect : files.onLocalFileSelect} />
  );

  return <DesktopFileView
    selectedFile={selected?.isBinary ? null : selected}
    pathOverride={selected?.path} isBinary={selected?.isBinary}
    primaryFileActions={selected && !loading && !error && !selected.isBinary &&
      <WebFileOpenActions key={selected.path} file={selected} />}
    workspaceName={selected?.source === "repository" ? repo?.name : undefined}
    isLoading={loading} error={error}
    filesOpen={open} onToggleFiles={toggle}
    onRefresh={available ? refresh : undefined}
    filesRail={<div className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col">
      {repository && checkoutTurn && repo && <p role="status" className="px-3 py-1 text-xs text-zinc-400">
        {expired && "Checkout unavailable. "}Browsing {branch} without task edits.
      </p>}
      {rail}
    </div>}
  />;
}
