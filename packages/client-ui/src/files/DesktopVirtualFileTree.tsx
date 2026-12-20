import { TreeFilter } from "../review/TreeFilter.js";
import { DesktopTreeExpansionButton } from "../review/DesktopTreeExpansionButton.js";
import type { FileExplorerCursor, FileExplorerEntry, FileExplorerReadPort } from "./FileExplorer.js";
import type { FileTreeBatchOperation } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const root = ".";
const moreLabel = "Load more files…";
const entryPath = (path: string) => path.replace(/\/$/, "");

export function DesktopVirtualFileTree({ listFiles, query, onQueryChange, searchResults, onFileClick }: {
  listFiles: FileExplorerReadPort;
  query: string;
  onQueryChange: (query: string) => void;
  searchResults?: ReactNode;
  onFileClick: (path: string) => void;
}) {
  const entries = useRef(new Map<string, FileExplorerEntry>());
  const openFile = useRef(onFileClick);
  useLayoutEffect(() => { openFile.current = onFileClick; }, [onFileClick]);

  const { model } = useFileTree({
    paths: [],
    initialExpansion: "closed",
    flattenEmptyDirectories: false,
    fileTreeSearchMode: "hide-non-matches",
    search: false,
    itemHeight: 26,
    renderRowDecoration: ({ row }) => {
      const entry = entries.current.get(entryPath(row.path));
      if (entry?.unavailableReason) return { text: "Unavailable", title: entry.unavailableReason };
      if (entry?.type === "symlink") return { text: "Symbolic link", title: "Symbolic links cannot be opened" };
      if (entry?.type === "other") return { text: "Special entry", title: "Special entries cannot be opened" };
      return null;
    },
    sort: (left, right) => {
      const leftAction = left.basename.startsWith(moreLabel);
      const rightAction = right.basename.startsWith(moreLabel);
      if (leftAction !== rightAction) return leftAction ? 1 : -1;
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
      return left.basename.localeCompare(right.basename, undefined, { numeric: true });
    },
  });
  // Local workspaces provide full-text search. Cloud can filter only the
  // entries already listed under the selected checkout lease.
  const filterLoaded = searchResults === undefined;
  useEffect(() => {
    if (filterLoaded) model.setSearch(query.trim() || null);
  }, [filterLoaded, model, query]);
  const [loadedDirectories, setLoadedDirectories] = useState<string[]>([]);
  const [rootState, setRootState] = useState<"loading" | "empty" | "ready">("loading");
  const [error, setError] = useState<{ path: string; message: string; retry: () => void } | null>(null);
  useEffect(() => {
    const cancel = new AbortController();
    const files = entries.current;
    const directories = new Map<string, { nextCursor: FileExplorerCursor | null; more: string | null }>();
    const pagination = new Map<string, string>();
    const loading = new Set<string>();
    const failed = new Set<string>();
    let previousSelection: string | undefined;

    async function load(path: string) {
      if (cancel.signal.aborted || loading.has(path)) return;
      const previous = directories.get(path);
      if (previous?.nextCursor === null) return;
      loading.add(path);
      setError((current) => current?.path === path ? null : current);

      function retry() {
        failed.delete(path);
        void load(path);
      }

      try {
        const page = await listFiles(path, previous?.nextCursor ?? null, cancel.signal);
        if (cancel.signal.aborted) return;

        const operations: FileTreeBatchOperation[] = [];
        if (previous?.more) {
          pagination.delete(previous.more);
          operations.push({ type: "remove", path: previous.more });
        }
        for (const entry of page.entries) {
          if (files.has(entry.path)) continue;
          files.set(entry.path, entry);
          if (page.recursive && entry.type === "directory") {
            directories.set(entry.path, { nextCursor: null, more: null });
          }
          const treePath = entry.type === "directory" && !entry.unavailableReason ? `${entry.path}/` : entry.path;
          operations.push({ type: "add", path: treePath });
        }

        let more: string | null = null;
        if (page.nextCursor !== null) {
          more = path === root ? moreLabel : `${path}/${moreLabel}`;
          while (files.has(more)) more += "…";
          pagination.set(more, path);
          operations.push({ type: "add", path: more });
        }
        directories.set(path, { nextCursor: page.nextCursor, more });
        if (operations.length) model.batch(operations);
        if (path === root) setRootState(files.size || more ? "ready" : "empty");
        if (page.recursive || (path !== root && !previous)) {
          setLoadedDirectories([...directories.keys()].filter((folder) => folder !== root).sort());
        }
      } catch (cause) {
        if (!cancel.signal.aborted) {
          failed.add(path);
          setError({ path, message: cause instanceof Error ? cause.message : "Workspace files could not be listed.", retry });
        }
      } finally {
        loading.delete(path);
      }
    }

    const unsubscribe = model.subscribe(() => {
      const selected = model.getSelectedPaths();
      const path = selected.length === 1 ? selected[0] : undefined;
      if (path !== previousSelection) {
        previousSelection = path;
        if (path !== undefined) {
          const folder = pagination.get(path);
          const entry = files.get(entryPath(path));
          if (folder !== undefined) {
            void load(folder);
            model.getItem(path)?.deselect();
          } else if (entry?.type === "file" && !entry.unavailableReason) {
            openFile.current(entry.path);
          }
        }
      }
      const focused = model.getFocusedItem();
      if (focused?.isDirectory() && "isExpanded" in focused && focused.isExpanded()) {
        const folder = entryPath(focused.getPath());
        if (!directories.has(folder) && !failed.has(folder)) void load(folder);
      }
    });
    void load(root);

    return () => {
      cancel.abort();
      unsubscribe();
      files.clear();
      model.resetPaths([]);
    };
  }, [listFiles, model]);

  return (
    <>
      <div className="desktop-file-tree-toolbar">
        <TreeFilter value={query} onChange={onQueryChange} placeholder={filterLoaded ? "Filter loaded files" : "Search files"} />
        <DesktopTreeExpansionButton model={model} directories={loadedDirectories} disabled={Boolean(query.trim())} />
      </div>
      {query.trim() ? searchResults : null}
      <div className="desktop-file-tree-body" hidden={!filterLoaded && Boolean(query.trim())}>
        {error ? (
          <div role="alert" className="desktop-file-tree-status">
            <p>{error.message}</p>
            <button type="button" onClick={error.retry}>Retry</button>
          </div>
        ) : rootState === "loading" ? (
          <p role="status" className="desktop-file-tree-status">Loading files…</p>
        ) : rootState === "empty" ? (
          <p role="status" className="desktop-file-tree-status">No files found</p>
        ) : null}
        <FileTree model={model} className="desktop-file-tree" aria-label="Workspace files" />
      </div>
    </>
  );
}
