import { DesktopTreeExpansionButton } from "./DesktopTreeExpansionButton";
import { TreeFilter } from "@legioncode/client-ui";
import { prepareFileTreeInput, type FileTreeBatchOperation } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { DesktopReviewFile } from "./DesktopReviewPresentation";

export function DesktopChangedFilesTree({ files, selectedPath, onSelect, emptyLabel, truncated = false, showCount = true }: {
  files: readonly DesktopReviewFile[];
  selectedPath: string | null;
  onSelect: (file: DesktopReviewFile) => void;
  emptyLabel: string;
  truncated?: boolean;
  showCount?: boolean;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const byPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const [prepared] = useState(() => prepareFileTreeInput(files.map((file) => file.path), { flattenEmptyDirectories: true }));
  const directories = useMemo(() => {
    const paths = new Set<string>();
    for (const file of files) {
      let folder = file.path;
      while (folder.includes("/")) {
        folder = folder.slice(0, folder.lastIndexOf("/"));
        paths.add(folder);
      }
    }
    return [...paths].sort();
  }, [files]);
  const status = useMemo(() => files.map(({ path, status }) => ({ path, status })), [files]);
  const current = useRef({ byPath, onSelect, selectedPath });
  useEffect(() => { current.current = { byPath, onSelect, selectedPath }; }, [byPath, onSelect, selectedPath]);
  const { model } = useFileTree({
    preparedInput: prepared,
    gitStatus: status,
    initialExpansion: "open",
    flattenEmptyDirectories: true,
    fileTreeSearchMode: "hide-non-matches",
    search: false,
    itemHeight: 26,
    onSelectionChange: ([path]) => {
      const file = path && current.current.byPath.get(path);
      if (file && path !== current.current.selectedPath) current.current.onSelect(file);
    },
  });
  const previous = useRef(byPath);
  useEffect(() => {
    if (previous.current === byPath) return;
    const operations: FileTreeBatchOperation[] = [];
    for (const path of previous.current.keys()) if (!byPath.has(path)) operations.push({ type: "remove", path });
    for (const path of byPath.keys()) if (!previous.current.has(path)) operations.push({ type: "add", path });
    if (operations.length) model.batch(operations);
    model.setGitStatus(status);
    previous.current = byPath;
  }, [model, byPath, status]);
  useEffect(() => { model.setSearch(search || null); }, [model, search]);
  useEffect(() => {
    for (const path of model.getSelectedPaths()) {
      if (selectedPath !== path) model.getItem(path)?.deselect();
    }
    if (selectedPath && byPath.has(selectedPath) && !model.getSelectedPaths().includes(selectedPath)) {
      model.getItem(selectedPath)?.select();
    }
  }, [model, selectedPath, byPath]);

  function closeSearch() {
    setQuery("");
    setSearchOpen(false);
    searchButton.current?.focus();
  }

  const count = files.length.toLocaleString();
  return (
    <section className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Changes file tree">
      <div className="desktop-changed-files-header">
        <span>Changed files</span>
        {showCount ? (
          <span className="desktop-changed-files-count" title={`${truncated ? "At least " : ""}${count} changed ${files.length === 1 ? "file" : "files"}`}>
            {count}{truncated ? "+" : ""}
          </span>
        ) : null}
        <button ref={searchButton} type="button" className="desktop-sidebar-tab-action"
          title="Search changed files" aria-label="Search changed files" aria-expanded={searchOpen}
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
          <Search size={15} aria-hidden="true" />
        </button>
        <DesktopTreeExpansionButton model={model} directories={directories} disabled={Boolean(search)} />
      </div>
      {searchOpen ? (
        <div className="desktop-file-tree-toolbar" onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); closeSearch(); }
        }}>
          <TreeFilter value={query} onChange={setQuery} placeholder="Search changed files" autoFocus />
        </div>
      ) : null}
      {files.length ? <FileTree model={model} className="desktop-file-tree" aria-label="Changed files tree" />
        : <p role="status" className="desktop-file-tree-status">{emptyLabel}</p>}
    </section>
  );
}
