import {
  TreeFilter,
  type FileExplorerCursor,
  type FileExplorerEntry,
  type FileExplorerReadPort,
} from "@legioncode/client-ui";
import { FileTree, useFileTree, useFileTreeSelector } from "@pierre/trees/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const ROOT = ".";

type DirectoryPage =
  | { status: "loading" }
  | { status: "ready"; cursor: FileExplorerCursor | null }
  | { status: "error"; cursor: FileExplorerCursor | null; message: string };

interface Props {
  listFiles: FileExplorerReadPort;
  onFileClick: (path: string) => void;
}

export function DesktopWorkspaceTree({ listFiles, onFileClick }: Props) {
  const entries = useRef(new Map<string, FileExplorerEntry>());
  const directories = useRef(new Map<string, DirectoryPage>());
  const requests = useRef(new Map<string, AbortController>());
  const onSelectFile = useRef(onFileClick);
  const [query, setQuery] = useState("");
  const [directoryPages, setDirectoryPages] = useState<ReadonlyMap<string, DirectoryPage>>(new Map());

  useLayoutEffect(() => {
    onSelectFile.current = onFileClick;
  }, [onFileClick]);

  const { model } = useFileTree({
    paths: [],
    initialExpansion: "closed",
    fileTreeSearchMode: "hide-non-matches",
    itemHeight: 24,
    onSearchChange: (value) => { if (value === null) setQuery(""); },
    onSelectionChange: (paths) => {
      const [path] = paths;
      if (!path || paths.length !== 1) return;
      const entry = entries.current.get(path);
      if (entry?.type === "file" && !entry.unavailableReason) {
        onSelectFile.current(entry.path);
      }
    },
    renderRowDecoration: ({ item }) => {
      const entry = entries.current.get(item.path.replace(/\/$/, ""));
      const reason = entry?.unavailableReason
        ?? (entry?.type === "symlink" ? "Symbolic link" : undefined)
        ?? (entry?.type === "other" ? "Special entry" : undefined);
      return reason ? { text: reason, title: reason } : null;
    },
  });

  const visibleCount = useFileTreeSelector(model, (tree) => tree.getVisibleCount());

  const loadDirectory = useCallback(async (path: string, cursor: FileExplorerCursor | null) => {
    if (requests.current.has(path)) return;
    const request = new AbortController();
    requests.current.set(path, request);
    const publish = (page: DirectoryPage) => {
      directories.current.set(path, page);
      setDirectoryPages(new Map(directories.current));
    };
    publish({ status: "loading" });
    try {
      const page = await listFiles(path, cursor, request.signal);
      if (request.signal.aborted) return;
      const additions = [];
      for (const entry of page.entries) {
        if (entries.current.has(entry.path)) continue;
        entries.current.set(entry.path, entry);
        additions.push({
          type: "add" as const,
          path: entry.type === "directory" && !entry.unavailableReason
            ? `${entry.path}/`
            : entry.path,
        });
      }
      model.batch(additions);
      publish({ status: "ready", cursor: page.nextCursor });
    } catch (error) {
      if (request.signal.aborted) return;
      publish({
        status: "error",
        cursor,
        message: error instanceof Error ? error.message : "Files could not be listed.",
      });
    } finally {
      if (requests.current.get(path) === request) requests.current.delete(path);
    }
  }, [listFiles, model]);

  useEffect(() => {
    const pending = requests.current;
    const unsubscribe = model.subscribe(() => {
      const item = model.getFocusedItem();
      if (!item || !("isExpanded" in item) || !item.isExpanded()) return;
      const path = item.getPath().replace(/\/$/, "");
      if (directories.current.has(path) || model.isSearchOpen()) return;
      void loadDirectory(path, null);
    });
    void loadDirectory(ROOT, null);
    return () => {
      unsubscribe();
      for (const request of pending.values()) request.abort();
      pending.clear();
    };
  }, [loadDirectory, model]);

  const actionablePages = [...directoryPages].filter(([, page]) =>
    page.status !== "ready" || page.cursor !== null,
  );
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--lc-workspace-view-bg,#111113)]">
      <TreeFilter
        value={query}
        placeholder="Filter loaded files…"
        onChange={(value) => {
          setQuery(value);
          model.setSearch(value.trim() || null);
        }}
      />
      <FileTree
        model={model}
        aria-label="Workspace files"
        className="desktop-workspace-tree min-h-0 flex-1"
      />
      {visibleCount === 0 && directoryPages.get(ROOT)?.status === "ready" ? (
        <p role="status" className="absolute inset-x-3 top-16 text-center text-xs text-zinc-400">
          {query.trim() ? "No matching loaded files" : "No files found"}
        </p>
      ) : null}
      {actionablePages.length > 0 ? (
        <div className="max-h-28 shrink-0 overflow-y-auto border-t border-zinc-800 px-3 py-1 text-xs text-zinc-400">
          {actionablePages.map(([path, page]) => {
            const folder = path === ROOT ? "workspace" : path;
            if (page.status === "loading") {
              return <p key={path} role="status" className="py-1.5">Loading {folder}…</p>;
            }
            return (
              <div key={path}>
                {page.status === "error" ? <p role="alert" className="py-1 text-rose-300">{page.message}</p> : null}
                <button
                  type="button"
                  title={path}
                  className="block max-w-full truncate rounded px-1.5 py-1 text-left hover:bg-zinc-800 hover:text-zinc-200"
                  onClick={() => void loadDirectory(path, page.cursor)}
                >
                  {page.status === "error" ? "Retry listing" : "Load more files in"} {folder}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
